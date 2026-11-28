import React, { useCallback, useEffect, useState } from 'react';
import { DirectConnectModal } from './components/DirectConnectModal';
import { Layout, type RouteKey } from './components/Layout';
import { OfflineIndicator } from './components/OfflineIndicator';
import { AuthProvider } from './context/AuthContext';
import { apiRequest } from './lib/api';
import { ActivityLogsPage } from './pages/ActivityLogsPage';
import { AdminPage } from './pages/AdminPage';
import { AiChatPage } from './pages/AiChatPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AuthPage } from './pages/AuthPage';
import { BotsPage } from './pages/BotsPage';
import { BroadcastPage } from './pages/BroadcastPage';
import { ChannelDetailPage } from './pages/ChannelDetailPage';
import { DashboardPage } from './pages/DashboardPage';
import { FirebaseStatusPage } from './pages/FirebaseStatusPage';
import { GroupDetailPage } from './pages/GroupDetailPage';
import { HomePage } from './pages/HomePage';
import { LeaderboardPage } from './pages/LeaderboardPage';
import { MembersPage } from './pages/MembersPage';
import { MusicPage } from './pages/MusicPage';
import { MyChannelsPage } from './pages/MyChannelsPage';
import { MyGroupsPage } from './pages/MyGroupsPage';
import { ProfilePage } from './pages/ProfilePage';
import { ReportsPage } from './pages/ReportsPage';
import { SecurityPage } from './pages/SecurityPage';
import { SettingsPage } from './pages/SettingsPage';
import { SetupGuidePage } from './pages/SetupGuidePage';
import { TagCenterPage } from './pages/TagCenterPage';
import { UpdatesPage } from './pages/UpdatesPage';
import type { DashboardPayload } from './types/api';

function parseLocation(): {
  route: RouteKey;
  groupId: number | null;
  channelId: number | null;
} {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  if (path === '/') return { route: 'home', groupId: null, channelId: null };
  if (path === '/dashboard') return { route: 'dashboard', groupId: null, channelId: null };
  if (path === '/leaderboard' || path === '/rankings') {
    return { route: 'leaderboard', groupId: null, channelId: null };
  }
  if (path === '/members') return { route: 'members', groupId: null, channelId: null };
  if (path === '/top-3') return { route: 'top3', groupId: null, channelId: null };
  if (path === '/top-10') return { route: 'top10', groupId: null, channelId: null };
  if (path === '/top-20') return { route: 'top20', groupId: null, channelId: null };
  if (path === '/top-50') return { route: 'top50', groupId: null, channelId: null };
  if (path === '/top-100') return { route: 'top100', groupId: null, channelId: null };
  if (path === '/groups') return { route: 'groups', groupId: null, channelId: null };
  if (path === '/my-groups') return { route: 'my-groups', groupId: null, channelId: null };
  if (path === '/my-channels' || path === '/channels') {
    return { route: 'my-channels', groupId: null, channelId: null };
  }
  if (path === '/analytics') return { route: 'analytics', groupId: null, channelId: null };
  if (path === '/activity-logs') {
    return { route: 'activity-logs', groupId: null, channelId: null };
  }
  if (path === '/firebase-status') {
    return { route: 'firebase-status', groupId: null, channelId: null };
  }
  if (path === '/security') return { route: 'security', groupId: null, channelId: null };
  if (path === '/reports') return { route: 'reports', groupId: null, channelId: null };
  if (path === '/broadcast') return { route: 'broadcast', groupId: null, channelId: null };
  if (path === '/tag-center' || path === '/tag-all') {
    return { route: 'tag-center', groupId: null, channelId: null };
  }
  if (path === '/ai-chat' || path === '/ai-assistant') {
    return { route: 'ai-chat', groupId: null, channelId: null };
  }
  if (path === '/music') return { route: 'music', groupId: null, channelId: null };
  if (path === '/bots') return { route: 'bots', groupId: null, channelId: null };
  if (path === '/clone-bots') return { route: 'clone-bots', groupId: null, channelId: null };
  if (path === '/updates') return { route: 'updates', groupId: null, channelId: null };
  if (path === '/profile') return { route: 'profile', groupId: null, channelId: null };
  if (path === '/settings') return { route: 'settings', groupId: null, channelId: null };
  if (path === '/help' || path === '/setup') {
    return { route: 'help', groupId: null, channelId: null };
  }
  if (path === '/admin') return { route: 'admin', groupId: null, channelId: null };
  if (path === '/login') return { route: 'login', groupId: null, channelId: null };
  if (path === '/signup') return { route: 'signup', groupId: null, channelId: null };
  if (path === '/forgot-password') {
    return { route: 'forgot-password', groupId: null, channelId: null };
  }

  const groupMatch = path.match(/^\/groups\/(\d+)$/);
  if (groupMatch) {
    return { route: 'group-detail', groupId: Number(groupMatch[1]), channelId: null };
  }
  const channelMatch = path.match(/^\/channels\/(\d+)$/);
  if (channelMatch) {
    return { route: 'channel-detail', groupId: null, channelId: Number(channelMatch[1]) };
  }

  return { route: 'home', groupId: null, channelId: null };
}

function routeToPath(route: RouteKey, groupId: number | null, channelId: number | null): string {
  switch (route) {
    case 'home':
      return '/';
    case 'dashboard':
      return '/dashboard';
    case 'leaderboard':
      return '/leaderboard';
    case 'members':
      return '/members';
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
    case 'group-detail':
      return groupId ? `/groups/${groupId}` : '/my-groups';
    case 'channel-detail':
      return channelId ? `/channels/${channelId}` : '/my-channels';
    case 'my-groups':
      return '/my-groups';
    case 'my-channels':
      return '/my-channels';
    case 'analytics':
      return '/analytics';
    case 'activity-logs':
      return '/activity-logs';
    case 'firebase-status':
      return '/firebase-status';
    case 'security':
      return '/security';
    case 'reports':
      return '/reports';
    case 'broadcast':
      return '/broadcast';
    case 'tag-center':
      return '/tag-center';
    case 'ai-chat':
      return '/ai-chat';
    case 'music':
      return '/music';
    case 'bots':
      return '/bots';
    case 'clone-bots':
      return '/clone-bots';
    case 'updates':
      return '/updates';
    case 'profile':
      return '/profile';
    case 'settings':
      return '/settings';
    case 'help':
      return '/help';
    case 'admin':
      return '/admin';
    case 'login':
      return '/login';
    case 'signup':
      return '/signup';
    case 'forgot-password':
      return '/forgot-password';
  }
}

const BREADCRUMBS: Record<RouteKey, string> = {
  home: 'KRISH GROUP RANKING PRO · Overview',
  dashboard: 'Command Dashboard',
  leaderboard: 'Rankings & Leaderboard',
  members: 'Members Directory',
  top3: 'Top 3 Podium',
  top10: 'Top 10 Leaderboard',
  top20: 'Top 20 Leaderboard',
  top50: 'Top 50 Leaderboard',
  top100: 'Top 100 Leaderboard',
  groups: 'All Verified Groups',
  'group-detail': 'Group Details & Management',
  'channel-detail': 'Channel Details',
  'my-groups': 'Groups',
  'my-channels': 'Channels',
  analytics: 'Analytics',
  'activity-logs': 'Activity Logs',
  'firebase-status': 'Firebase & Cloud Status',
  security: 'Group Security',
  reports: 'Reports & Snapshots',
  broadcast: 'Broadcast Center',
  'tag-center': 'Tag All · Member Tag Center',
  'ai-chat': 'KRISH AI Assistant',
  music: 'Music Studio & Voice Player',
  bots: 'Bot Manager',
  'clone-bots': 'Clone Bot Network',
  updates: 'Roadmap & Releases',
  profile: 'User Profile & Notifications',
  settings: 'Settings',
  help: 'Help Center & Bot Setup',
  admin: 'Admin Panel',
  login: 'Sign In',
  signup: 'Create Account',
  'forgot-password': 'Reset Password',
};

const AppShell: React.FC = () => {
  const initial = parseLocation();
  const [route, setRoute] = useState<RouteKey>(initial.route);
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(initial.groupId);
  const [selectedChannelId, setSelectedChannelId] = useState<number | null>(initial.channelId);
  const [globalSearch, setGlobalSearch] = useState('');

  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [connectMode, setConnectMode] = useState<'group' | 'channel'>('group');

  const [dashboardData, setDashboardData] = useState<DashboardPayload | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(true);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [refreshingIntegration, setRefreshingIntegration] = useState(false);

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

  useEffect(() => {
    const handlePopState = () => {
      const next = parseLocation();
      setRoute(next.route);
      setSelectedGroupId(next.groupId);
      setSelectedChannelId(next.channelId);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = useCallback(
    (nextRoute: RouteKey, opts?: { groupId?: number | null; channelId?: number | null }) => {
      const gId = opts?.groupId ?? null;
      const cId = opts?.channelId ?? null;
      setRoute(nextRoute);
      setSelectedGroupId(gId);
      setSelectedChannelId(cId);
      const nextPath = routeToPath(nextRoute, gId, cId);
      if (window.location.pathname !== nextPath) {
        window.history.pushState({}, '', nextPath);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    []
  );

  const openConnect = useCallback((mode: 'group' | 'channel' = 'group') => {
    setConnectMode(mode);
    setConnectModalOpen(true);
  }, []);

  const handleGlobalSearch = useCallback(
    (query: string) => {
      setGlobalSearch(query);
      navigate('leaderboard');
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
      >
        {route === 'home' && (
          <HomePage
            data={dashboardData}
            loading={dashboardLoading}
            error={dashboardError}
            refreshingIntegration={refreshingIntegration}
            onRefreshDashboard={loadDashboard}
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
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

        {route === 'members' && (
          <MembersPage onSelectGroup={(id) => navigate('group-detail', { groupId: id })} />
        )}

        {route === 'group-detail' && selectedGroupId !== null && (
          <GroupDetailPage
            groupId={selectedGroupId}
            onBack={() => navigate('my-groups')}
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

        {route === 'analytics' && <AnalyticsPage />}

        {route === 'activity-logs' && (
          <ActivityLogsPage onNavigateAuth={() => navigate('login')} />
        )}

        {route === 'firebase-status' && (
          <FirebaseStatusPage onNavigateAuth={() => navigate('login')} />
        )}

        {route === 'security' && (
          <SecurityPage
            onNavigateAuth={() => navigate('login')}
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
          />
        )}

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

        {route === 'tag-center' && (
          <TagCenterPage
            onNavigateAuth={() => navigate('login')}
            onOpenConnect={() => openConnect('group')}
          />
        )}

        {route === 'ai-chat' && <AiChatPage onNavigateAuth={() => navigate('login')} />}

        {route === 'music' && <MusicPage onNavigateAuth={() => navigate('login')} />}

        {(route === 'bots' || route === 'clone-bots') && (
          <BotsPage
            viewMode={route === 'clone-bots' ? 'clones' : 'manager'}
            onNavigateAuth={() => navigate('login')}
            onSelectGroup={(id) => navigate('group-detail', { groupId: id })}
          />
        )}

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

        {route === 'admin' && (
          <AdminPage
            integration={dashboardData?.integration ?? null}
            onRefreshIntegration={() => loadDashboard(true)}
            onNavigateAuth={() => navigate('login')}
            onNavigate={(r) => navigate(r)}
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

      <OfflineIndicator />
    </>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <AppShell />
    </AuthProvider>
  );
}
