import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DirectConnectModal } from './components/DirectConnectModal';
import { Layout, type RouteKey } from './components/Layout';
import { OfflineIndicator } from './components/OfflineIndicator';
import { OnboardingModal } from './components/OnboardingModal';
import { AuthProvider, useAuth } from './context/AuthContext';
import { LanguageProvider } from './context/LanguageContext';
import { apiRequest } from './lib/api';
import {
  syncVerifiedGroupsToFirestore,
  type VerifiedGroupSyncInput,
} from './lib/firestore-groups';
import { AdminPage } from './pages/AdminPage';
import { AiBotStudioPage } from './pages/AiBotStudioPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AuthPage } from './pages/AuthPage';
import { BotLogsPage } from './pages/BotLogsPage';
import { BotsPage } from './pages/BotsPage';
import { TelegramBotSettingsPage } from './pages/TelegramBotSettingsPage';
import { BroadcastPage } from './pages/BroadcastPage';
import { ChannelDetailPage } from './pages/ChannelDetailPage';
import { DashboardPage } from './pages/DashboardPage';
import { GroupDetailPage } from './pages/GroupDetailPage';
import { GrowthCenterPage } from './pages/GrowthCenterPage';
import { PromotionCenterPage } from './pages/PromotionCenterPage';
import { HomePage } from './pages/HomePage';
import { LeaderboardPage } from './pages/LeaderboardPage';
import { MyChannelsPage } from './pages/MyChannelsPage';
import { MyGroupsPage } from './pages/MyGroupsPage';
import { ProfilePage } from './pages/ProfilePage';
import { ReportsPage } from './pages/ReportsPage';
import { SettingsPage } from './pages/SettingsPage';
import { SetupGuidePage } from './pages/SetupGuidePage';
import { UpdatesPage } from './pages/UpdatesPage';
import { MemberRankingsPage } from './pages/MemberRankingsPage';
import { ArenaDashboard } from './pages/arena/ArenaDashboard';
import { ArenaMissionsPage } from './pages/arena/ArenaMissionsPage';
import { TrophyCasePage } from './pages/arena/TrophyCasePage';
import { RewardsShopPage } from './pages/arena/RewardsShopPage';
import { PublicProfilePage } from './pages/arena/PublicProfilePage';
import { MiniGamesPage } from './pages/arena/MiniGamesPage';
import { AiRecapPage } from './pages/arena/AiRecapPage';
import type { DashboardPayload } from './types/api';
import { XpLevelsPage } from './pages/XpLevelsPage';
import { AutomationCenterPage } from './pages/AutomationCenterPage';
import { CommandCenterPage } from './pages/CommandCenterPage';
import { SecurityCenterPage } from './pages/SecurityCenterPage';
import { AllFreeDashboardPage } from './pages/AllFreeDashboardPage';
import { SystemHealthPage } from './pages/SystemHealthPage';
import { AiAssistantPage } from './pages/AiAssistantPage';
import { DatabaseHealthPage } from './pages/DatabaseHealthPage';
import { VideoCenterPage } from './pages/VideoCenterPage';
import { StickerToolsPage } from './pages/StickerToolsPage';
import { AutoDeleteMediaPage } from './pages/AutoDeleteMediaPage';
import { DonationsPage } from './pages/DonationsPage';
import { OwnerPanelPage } from './pages/OwnerPanelPage';
import { SubscriptionPage } from './pages/SubscriptionPage';
import { PicWorkBotPage } from './pages/PicWorkBotPage';
import { AndroidAppPage } from './pages/AndroidAppPage';
import { MessageControlCenterPage } from './pages/MessageControlCenterPage';
import { GroupLinksPage } from './pages/GroupLinksPage';
import { InfoAnalyticsHubPage, type InfoHubTab } from './pages/InfoAnalyticsHubPage';
import { UserDetailPage } from './pages/UserDetailPage';
import { SearchPage } from './pages/SearchPage';
import { TodayActivityPage } from './pages/TodayActivityPage';
import { GlobalStatsPage } from './pages/GlobalStatsPage';
import { AiActivityRecapsPage } from './pages/AiActivityRecapsPage';
import { ProFeaturesPage } from './pages/ProFeaturesPage';

function parseLocation(): {
  route: RouteKey;
  groupId: number | null;
  channelId: number | null;
  userId: string | null;
  searchQuery: string;
} {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  const searchQuery = new URLSearchParams(window.location.search).get('q') ?? '';
  if (path === '/') return { route: 'home', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/dashboard') return { route: 'dashboard', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/leaderboard') return { route: 'leaderboard', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/top-3') return { route: 'top3', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/top-10') return { route: 'top10', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/top-20') return { route: 'top20', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/top-50') return { route: 'top50', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/top-100') return { route: 'top100', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/groups') return { route: 'groups', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/users') return { route: 'users', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/today') return { route: 'today', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/global-stats') return { route: 'global-stats', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/ai-recaps') return { route: 'ai-recaps', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/pro') return { route: 'pro', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/search') return { route: 'search', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/my-groups') return { route: 'my-groups', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/my-channels') return { route: 'my-channels', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/growth-center') return { route: 'growth-center', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/promotion-center') return { route: 'promotion-center', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/xp-levels') return { route: 'xp-levels', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/tournament-center') return { route: 'tournament-center', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/automation-center') return { route: 'automation-center', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/command-center') return { route: 'command-center', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/security-center') return { route: 'security-center', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/all-free') {
    const qGroup = new URLSearchParams(window.location.search).get('groupId');
    const parsedG = qGroup && /^\d+$/.test(qGroup) ? Number(qGroup) : null;
    return { route: 'all-free', groupId: parsedG, channelId: null, userId: null, searchQuery };
  }
  if (path === '/system-health') return { route: 'system-health', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/ai-assistant') return { route: 'ai-assistant', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/gaming-center') return { route: 'gaming-center', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/couple' || path === '/couple-zone') return { route: 'couple-zone', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/members') return { route: 'members', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/arena') return { route: 'arena', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/arena/missions') return { route: 'arena-missions', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/arena/trophies') return { route: 'arena-trophies', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/arena/shop') return { route: 'arena-shop', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/arena/public') return { route: 'arena-public', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/arena/games') return { route: 'arena-games', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/arena/recap') return { route: 'arena-recap', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/analytics') return { route: 'analytics', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/admin/database-health') return { route: 'database-health', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/reports') return { route: 'reports', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/broadcast') return { route: 'broadcast', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/bots') return { route: 'bots', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/telegram-settings') return { route: 'telegram-settings', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/ai-studio') return { route: 'ai-studio', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/bot-logs') return { route: 'bot-logs', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/updates') return { route: 'updates', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/profile') return { route: 'profile', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/settings') return { route: 'settings', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/help' || path === '/setup') {
    return { route: 'help', groupId: null, channelId: null, userId: null, searchQuery };
  }
  if (path === '/video-center') return { route: 'video-center', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/sticker-tools') return { route: 'sticker-tools', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/auto-delete') return { route: 'auto-delete', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/donations') return { route: 'donations', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/subscriptions') return { route: 'subscriptions', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/pic-work') return { route: 'pic-work', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/android-app') return { route: 'android-app', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/messages' || path === '/message-control') {
    return { route: 'message-control', groupId: null, channelId: null, userId: null, searchQuery };
  }
  if (path === '/group-links') {
    return { route: 'group-links', groupId: null, channelId: null, userId: null, searchQuery };
  }
  if (path === '/ai-info') return { route: 'ai-info', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/member-info') return { route: 'member-info', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/user-info') return { route: 'user-info', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/group-growth') return { route: 'group-growth', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/owner') return { route: 'owner-panel', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/admin') return { route: 'admin', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/login') return { route: 'login', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/signup') return { route: 'signup', groupId: null, channelId: null, userId: null, searchQuery };
  if (path === '/forgot-password') {
    return { route: 'forgot-password', groupId: null, channelId: null, userId: null, searchQuery };
  }

  const groupMatch = path.match(/^\/groups\/(\d+)$/);
  if (groupMatch) {
    return { route: 'group-detail', groupId: Number(groupMatch[1]), channelId: null, userId: null, searchQuery };
  }
  const userMatch = path.match(/^\/users\/([0-9]{2,30})$/);
  if (userMatch) {
    return { route: 'user-detail', groupId: null, channelId: null, userId: userMatch[1], searchQuery };
  }
  const channelMatch = path.match(/^\/channels\/(\d+)$/);
  if (channelMatch) {
    return { route: 'channel-detail', groupId: null, channelId: Number(channelMatch[1]), userId: null, searchQuery };
  }

  return { route: 'home', groupId: null, channelId: null, userId: null, searchQuery };
}

function routeToPath(
  route: RouteKey,
  groupId: number | null,
  channelId: number | null,
  userId: string | null = null,
  searchQuery: string = ''
): string {
  switch (route) {
    case 'home':
      return '/';
    case 'dashboard':
      return '/dashboard';
    case 'leaderboard':
      return '/leaderboard';
    case 'top3':
      return '/top-3';
    case 'top10':
      return '/top-10';
    case 'top20':
      return '/top-20';
    case 'top50':
      return '/top-50';
    case 'top100':
      return '/top-100';
    case 'groups':
      return '/groups';
    case 'users':
      return '/users';
    case 'user-detail':
      return userId ? `/users/${userId}` : '/users';
    case 'today':
      return '/today';
    case 'global-stats':
      return '/global-stats';
    case 'ai-recaps':
      return '/ai-recaps';
    case 'pro':
      return '/pro';
    case 'search':
      return searchQuery.trim() ? `/search?q=${encodeURIComponent(searchQuery.trim())}` : '/search';
    case 'group-detail':
      return groupId ? `/groups/${groupId}` : '/groups';
    case 'channel-detail':
      return channelId ? `/channels/${channelId}` : '/my-channels';
    case 'my-groups':
      return '/my-groups';
    case 'my-channels':
      return '/my-channels';
    case 'growth-center':
      return '/growth-center';
    case 'promotion-center':
      return '/promotion-center';
    case 'xp-levels':
      return '/xp-levels';
    case 'tournament-center':
      return '/tournament-center';
    case 'automation-center':
      return '/automation-center';
    case 'command-center':
      return '/command-center';
    case 'security-center':
      return '/security-center';
    case 'all-free':
      return groupId ? `/all-free?groupId=${groupId}` : '/all-free';
    case 'system-health':
      return '/system-health';
    case 'ai-assistant':
      return '/ai-assistant';
    case 'gaming-center':
      return '/gaming-center';
    case 'couple-zone':
      return '/couple';
    case 'members':
      return '/members';
    case 'arena':
      return '/arena';
    case 'arena-missions':
      return '/arena/missions';
    case 'arena-trophies':
      return '/arena/trophies';
    case 'arena-shop':
      return '/arena/shop';
    case 'arena-public':
      return '/arena/public';
    case 'arena-games':
      return '/arena/games';
    case 'arena-recap':
      return '/arena/recap';
    case 'analytics':
      return '/analytics';
    case 'reports':
      return '/reports';
    case 'broadcast':
      return '/broadcast';
    case 'bots':
      return '/bots';
    case 'telegram-settings':
      return '/telegram-settings';
    case 'ai-studio':
      return '/ai-studio';
    case 'bot-logs':
      return '/bot-logs';
    case 'updates':
      return '/updates';
    case 'profile':
      return '/profile';
    case 'settings':
      return '/settings';
    case 'help':
      return '/help';
    case 'video-center':
      return '/video-center';
    case 'sticker-tools':
      return '/sticker-tools';
    case 'auto-delete':
      return '/auto-delete';
    case 'donations':
      return '/donations';
    case 'subscriptions':
      return '/subscriptions';
    case 'pic-work':
      return '/pic-work';
    case 'group-systems':
      return '/group-systems';
    case 'android-app':
      return '/android-app';
    case 'message-control':
      return '/messages';
    case 'group-links':
      return '/group-links';
    case 'ai-info':
      return '/ai-info';
    case 'member-info':
      return '/member-info';
    case 'user-info':
      return '/user-info';
    case 'group-growth':
      return '/group-growth';
    case 'owner-panel':
      return '/owner';
    case 'admin':
      return '/admin';
    case 'database-health':
      return '/admin/database-health';
    case 'login':
      return '/login';
    case 'signup':
      return '/signup';
    case 'forgot-password':
      return '/forgot-password';
  }
}

const BREADCRUMBS: Record<RouteKey, string> = {
  home: 'Home',
  dashboard: 'User Dashboard',
  leaderboard: 'Global Leaderboard',
  subscriptions: 'Kawaii Subscriptions & Pricing',
  top3: 'Top 3 Podium',
  top10: 'Top 10 Leaderboard',
  top20: 'Top 20 Leaderboard',
  top50: 'Top 50 Leaderboard',
  top100: 'Top 100 Leaderboard',
  groups: 'Active Telegram Groups',
  users: 'User Leaderboard',
  'user-detail': 'Member Details & Ranking',
  today: "Today's Activity",
  'global-stats': 'Global Statistics',
  'ai-recaps': 'AI Activity Recaps',
  pro: 'KRISH PRO Features',
  search: 'Search Groups & Users',
  'group-detail': 'Group Details & Activity',
  'channel-detail': 'Channel Details',
  'my-groups': 'My Groups',
  'my-channels': 'My Channels',
  'growth-center': 'Growth Center & Add to Group',
  'promotion-center': 'Promotion Center & Million User Growth Dashboard',
  'xp-levels': 'XP & Level Progression',
  'tournament-center': 'Tournament Center',
  'automation-center': 'Automation Center',
  'command-center': 'Universal Command Center',
  'security-center': 'Security Center',
  'all-free': 'ALL FREE Manager',
  'system-health': 'System Health Center',
  'ai-assistant': 'AI Assistant & Support',
  'gaming-center': 'Super Gaming Center (50+ Games)',
  'couple-zone': 'Couple & Duo Zone',
  members: 'Member Activity & Rankings',
  arena: 'Arena Gaming Dashboard',
  'arena-missions': 'Daily & Weekly Missions',
  'arena-trophies': 'Trophy Case & Achievements',
  'arena-shop': 'XP Vault & Rewards Shop',
  'arena-public': 'Public Competitor Profile',
  'arena-games': 'Arena Arcade & Mini-Games',
  'arena-recap': 'Gemini AI Season Recap',
  analytics: 'Analytics',
  reports: 'Reports & Snapshots',
  broadcast: 'Broadcast Center',
  bots: 'Multi-Bot Manager',
  'telegram-settings': 'Telegram Bot Token Settings',
  'ai-studio': 'Krish Bot Studio',
  'bot-logs': 'Telegram Bot & Webhook Logs',
  updates: 'Future Updates & Releases',
  profile: 'User Profile & Notifications',
  settings: 'Account Settings',
  help: 'Help Center & Bot Setup',
  'video-center': 'Video Center',
  'sticker-tools': 'Sticker Kang Tools',
  'auto-delete': 'Auto-Delete & Media Tools',
  donations: 'Telegram Stars & Donations',
  'pic-work': 'PIC WORK BOT Studio',
  'group-systems': 'Group Systems & Utilities',
  'android-app': 'Android App Companion',
  'message-control': 'Message Control Center',
  'group-links': 'Group Link System & Invites',
  'ai-info': 'Advanced AI Information',
  'member-info': 'Advanced Member Information',
  'user-info': 'Advanced User Information',
  'group-growth': 'Group Growth Analytics',
  'owner-panel': 'Owner Panel',
  admin: 'Admin Panel',
  'database-health': 'Database Health & Persistence',
  login: 'Sign In',
  signup: 'Create Account',
  'forgot-password': 'Reset Password',
};

const AppShell: React.FC = () => {
  const initial = parseLocation();
  const [route, setRoute] = useState<RouteKey>(initial.route);
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(initial.groupId);
  const [selectedChannelId, setSelectedChannelId] = useState<number | null>(initial.channelId);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(initial.userId);
  const [globalSearch, setGlobalSearch] = useState(initial.searchQuery);

  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [connectMode, setConnectMode] = useState<'group' | 'channel'>('group');
  const [guideOpen, setGuideOpen] = useState(false);

  const [dashboardData, setDashboardData] = useState<DashboardPayload | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(true);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [refreshingIntegration, setRefreshingIntegration] = useState(false);

  const { user, profile, getIdToken } = useAuth();
  const lastFirestoreSignatureRef = useRef<string>('');
  const firestoreSyncInFlightRef = useRef<boolean>(false);

  const loadDashboard = useCallback(async (forceIntegration = false) => {
    if (forceIntegration) {
      setRefreshingIntegration(true);
    } else {
      setDashboardLoading(true);
    }
    setDashboardError(null);
    try {
      if (forceIntegration) {
        await apiRequest('/api/integration/status?refresh=true');
      }
      const res = await apiRequest<DashboardPayload>('/api/dashboard');
      setDashboardData(res);
    } catch (err) {
      setDashboardError(err instanceof Error ? err.message : 'Unable to load platform state.');
    } finally {
      setDashboardLoading(false);
      setRefreshingIntegration(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard(false);
  }, [loadDashboard]);

  // Keep dashboard rankings & newly auto-activated groups live every 20s while visible
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        loadDashboard(false);
      }
    }, 20000);
    return () => window.clearInterval(timer);
  }, [loadDashboard]);

  // Automatically mirror newly activated / updated groups into Firebase Firestore verified_groups
  useEffect(() => {
    if (!user || !user.emailVerified) return;
    const isAdminUser =
      profile?.role === 'admin' || user.email?.toLowerCase() === 'sp.nke21@gmail.com';
    if (!isAdminUser || !dashboardData || !dashboardData.kpis) return;

    const triggerKey = `${dashboardData.kpis.registeredGroups ?? 0}:${dashboardData.kpis.totalGroupMembers ?? 0}:${dashboardData.kpis.totalVerifiedEventsAllTime ?? 0}`;
    if (firestoreSyncInFlightRef.current || lastFirestoreSignatureRef.current === triggerKey) {
      return;
    }

    let cancelled = false;
    firestoreSyncInFlightRef.current = true;

    (async () => {
      try {
        const token = await getIdToken();
        if (!token || cancelled) return;
        const adminStats = await apiRequest<{ groups: VerifiedGroupSyncInput[] }>(
          '/api/growth/admin-stats',
          { token }
        );
        if (cancelled || !Array.isArray(adminStats.groups) || adminStats.groups.length === 0) {
          lastFirestoreSignatureRef.current = triggerKey;
          return;
        }
        await syncVerifiedGroupsToFirestore(adminStats.groups);
        lastFirestoreSignatureRef.current = triggerKey;
      } catch {
        // Non-blocking background mirror sync
      } finally {
        firestoreSyncInFlightRef.current = false;
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user, profile, dashboardData, getIdToken]);

  useEffect(() => {
    const handlePopState = () => {
      const next = parseLocation();
      setRoute(next.route);
      setSelectedGroupId(next.groupId);
      setSelectedChannelId(next.channelId);
      setSelectedUserId(next.userId);
      setGlobalSearch(next.searchQuery);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = useCallback(
    (
      nextRoute: RouteKey,
      opts?: {
        groupId?: number | null;
        channelId?: number | null;
        userId?: string | null;
        searchQuery?: string;
      }
    ) => {
      const gId = opts?.groupId ?? null;
      const cId = opts?.channelId ?? null;
      const uId = opts?.userId ?? null;
      const qVal = opts?.searchQuery ?? (nextRoute === 'search' ? globalSearch : '');
      setRoute(nextRoute);
      setSelectedGroupId(gId);
      setSelectedChannelId(cId);
      setSelectedUserId(uId);
      const nextPath = routeToPath(nextRoute, gId, cId, uId, qVal);
      if (`${window.location.pathname}${window.location.search}` !== nextPath) {
        window.history.pushState({}, '', nextPath);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [globalSearch]
  );

  const openConnect = useCallback((mode: 'group' | 'channel' = 'group') => {
    setConnectMode(mode);
    setConnectModalOpen(true);
  }, []);

  const handleGlobalSearch = useCallback(
    (query: string) => {
      setGlobalSearch(query);
      navigate('search', { searchQuery: query });
    },
    [navigate]
  );

  const leaderboardTier =
    route === 'top3'
      ? 'top3'
      : route === 'top10'
      ? 'top10'
      : route === 'top20'
      ? 'top20'
      : route === 'top50'
      ? 'top50'
      : route === 'top100'
      ? 'top100'
      : 'all';

  return (
    <>
      <Layout
        currentRoute={route}
        breadcrumb={BREADCRUMBS[route]}
        onNavigate={(r) => navigate(r)}
        onGlobalSearch={handleGlobalSearch}
        onOpenConnect={openConnect}
        onOpenGuide={() => setGuideOpen(true)}
      >
        {route === 'home' && (
          <HomePage
            data={dashboardData}
            loading={dashboardLoading}
            error={dashboardError}
            refreshingIntegration={refreshingIntegration}
            onRefreshDashboard={loadDashboard}
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
            onSelectUser={(uid) => navigate('user-detail', { userId: uid })}
            onGlobalSearch={handleGlobalSearch}
            onNavigate={(r) => navigate(r)}
            onOpenConnect={openConnect}
          />
        )}

        {route === 'dashboard' && (
          <DashboardPage
            platformData={dashboardData}
            refreshingIntegration={refreshingIntegration}
            onRefreshPlatform={loadDashboard}
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
            onSelectChannel={(id) => navigate('channel-detail', { channelId: id })}
            onNavigate={(r) => navigate(r)}
            onOpenConnect={openConnect}
          />
        )}

        {['leaderboard', 'top3', 'top10', 'top20', 'top50', 'top100', 'groups'].includes(route) && (
          <LeaderboardPage
            initialTier={leaderboardTier}
            initialSearch={globalSearch}
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
            onOpenConnect={() => openConnect('group')}
          />
        )}

        {(route === 'users' || route === 'members') && (
          <MemberRankingsPage
            initialSearch={globalSearch}
            onSelectUser={(uid) => navigate('user-detail', { userId: uid })}
          />
        )}

        {route === 'user-detail' && selectedUserId && (
          <UserDetailPage
            telegramUserId={selectedUserId}
            onBack={() => navigate('users')}
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
          />
        )}

        {route === 'search' && (
          <SearchPage
            initialQuery={globalSearch}
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
            onSelectUser={(uid) => navigate('user-detail', { userId: uid })}
          />
        )}

        {route === 'today' && (
          <TodayActivityPage
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
            onSelectUser={(uid) => navigate('user-detail', { userId: uid })}
          />
        )}

        {route === 'global-stats' && <GlobalStatsPage />}

        {route === 'ai-recaps' && (
          <AiActivityRecapsPage
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
            onSelectUser={(uid) => navigate('user-detail', { userId: uid })}
          />
        )}

        {route === 'pro' && <ProFeaturesPage onNavigate={(r) => navigate(r)} />}

        {route === 'group-detail' && selectedGroupId !== null && (
          <GroupDetailPage
            groupId={selectedGroupId}
            onBack={() => navigate('groups')}
            onOpenAllFree={(id) => navigate('all-free', { groupId: id })}
            onSelectUser={(uid) => navigate('user-detail', { userId: uid })}
          />
        )}

        {route === 'channel-detail' && selectedChannelId !== null && (
          <ChannelDetailPage
            channelId={selectedChannelId}
            onBack={() => navigate('my-channels')}
            onNavigateBroadcast={() => navigate('broadcast')}
          />
        )}

        {route === 'my-groups' && (
          <MyGroupsPage
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
            onOpenConnectGroup={() => openConnect('group')}
            onNavigateAuth={() => navigate('login')}
          />
        )}

        {route === 'my-channels' && (
          <MyChannelsPage
            onSelectChannel={(id) => navigate('channel-detail', { channelId: id })}
            onOpenConnectChannel={() => openConnect('channel')}
            onNavigateBroadcast={() => navigate('broadcast')}
            onNavigateAuth={() => navigate('login')}
          />
        )}

        {route === 'growth-center' && (
          <GrowthCenterPage onSelectGroup={(id) => navigate('group-detail', { groupId: id })} />
        )}

        {route === 'promotion-center' && <PromotionCenterPage />}

        {route === 'xp-levels' && (
          <XpLevelsPage onSelectGroup={(id) => navigate('group-detail', { groupId: id })} />
        )}

        {route === 'automation-center' && <AutomationCenterPage />}
        {route === 'command-center' && <CommandCenterPage />}
        {route === 'security-center' && <SecurityCenterPage />}
        {route === 'all-free' && (
          <AllFreeDashboardPage
            initialGroupId={selectedGroupId}
            onNavigateAuth={() => navigate('login')}
            onNavigateGroups={() => navigate('my-groups')}
          />
        )}
        {route === 'system-health' && <SystemHealthPage />}
        {route === 'ai-assistant' && <AiAssistantPage />}

        {route === 'analytics' && <AnalyticsPage />}

        {route === 'reports' && (
          <ReportsPage
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
            onNavigateAuth={() => navigate('login')}
          />
        )}

        {route === 'broadcast' && (
          <BroadcastPage
            integration={dashboardData?.integration ?? null}
            maintenanceMode={dashboardData?.maintenanceMode}
            onNavigateAuth={() => navigate('login')}
            onOpenConnect={openConnect}
          />
        )}

        {route === 'bots' && (
          <BotsPage
            onNavigateAuth={() => navigate('login')}
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
          />
        )}

        {route === 'telegram-settings' && (
          <TelegramBotSettingsPage onNavigateAuth={() => navigate('login')} />
        )}

        {route === 'ai-studio' && <AiBotStudioPage />}

        {route === 'bot-logs' && <BotLogsPage />}

        {route === 'arena' && <ArenaDashboard />}
        {route === 'arena-missions' && <ArenaMissionsPage />}
        {route === 'arena-trophies' && <TrophyCasePage />}
        {route === 'arena-shop' && <RewardsShopPage />}
        {route === 'arena-public' && <PublicProfilePage />}
        {route === 'arena-games' && <MiniGamesPage />}
        {route === 'arena-recap' && <AiRecapPage />}

        {route === 'updates' && <UpdatesPage onNavigateAuth={() => navigate('login')} />}

        {route === 'profile' && (
          <ProfilePage
            onNavigate={(r) => navigate(r)}
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
          />
        )}

        {route === 'settings' && <SettingsPage onNavigate={(r) => navigate(r)} />}

        {route === 'help' && (
          <SetupGuidePage
            integration={dashboardData?.integration ?? null}
            refreshing={refreshingIntegration}
            onRefresh={() => loadDashboard(true)}
            onOpenConnect={openConnect}
          />
        )}

        {route === 'video-center' && <VideoCenterPage onNavigateAuth={() => navigate('login')} />}
        {route === 'sticker-tools' && <StickerToolsPage onNavigateAuth={() => navigate('login')} />}
        {route === 'auto-delete' && <AutoDeleteMediaPage onNavigateAuth={() => navigate('login')} />}
        {route === 'donations' && <DonationsPage onNavigateAuth={() => navigate('login')} />}
        {route === 'subscriptions' && <SubscriptionPage onNavigateAuth={() => navigate('login')} />}
        {route === 'pic-work' && <PicWorkBotPage />}
        {route === 'android-app' && <AndroidAppPage onNavigate={(r) => navigate(r)} />}
        {route === 'message-control' && (
          <MessageControlCenterPage
            onNavigateAuth={() => navigate('login')}
            onOpenConnect={() => openConnect('group')}
          />
        )}
        {route === 'group-links' && <GroupLinksPage />}
        {route === 'owner-panel' && (
          <OwnerPanelPage
            onNavigateAuth={() => navigate('login')}
            onNavigate={(r) => navigate(r)}
          />
        )}

        {route === 'admin' && (
          <AdminPage
            integration={dashboardData?.integration ?? null}
            onRefreshIntegration={() => loadDashboard(true)}
            onNavigateAuth={() => navigate('login')}
            onNavigate={(r) => navigate(r)}
          />
        )}

        {route === 'database-health' && <DatabaseHealthPage />}

        {(route === 'ai-info' ||
          route === 'member-info' ||
          route === 'user-info' ||
          route === 'group-growth') && (
          <InfoAnalyticsHubPage
            initialTab={
              route === 'ai-info'
                ? 'ai'
                : route === 'member-info'
                  ? 'members'
                  : route === 'user-info'
                    ? 'users'
                    : 'growth'
            }
            onTabNavigate={(tab: InfoHubTab) =>
              navigate(
                tab === 'ai'
                  ? 'ai-info'
                  : tab === 'members'
                    ? 'member-info'
                    : tab === 'users'
                      ? 'user-info'
                      : 'group-growth'
              )
            }
            onNavigateAuth={() => navigate('login')}
          />
        )}

        {(route === 'login' || route === 'signup' || route === 'forgot-password') && (
          <AuthPage
            mode={route}
            onSwitchMode={(m) => navigate(m)}
            onSuccess={() => navigate('dashboard')}
          />
        )}
      </Layout>

      <DirectConnectModal
        open={connectModalOpen}
        initialMode={connectMode}
        integration={dashboardData?.integration ?? null}
        onClose={() => setConnectModalOpen(false)}
        onGroupConnected={(groupId) => {
          setConnectModalOpen(false);
          loadDashboard(false);
          navigate('group-detail', { groupId });
        }}
        onChannelConnected={(channelId) => {
          setConnectModalOpen(false);
          loadDashboard(false);
          navigate('channel-detail', { channelId });
        }}
        onNavigateAuth={() => navigate('login')}
      />

      <OnboardingModal
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        onNavigate={(r) => navigate(r)}
      />

      <OfflineIndicator />
    </>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <LanguageProvider>
        <AppShell />
      </LanguageProvider>
    </AuthProvider>
  );
}
