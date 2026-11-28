import React, { useEffect, useState } from 'react';
import {
  Activity,
  AtSign,
  BarChart3,
  Bell,
  Bot,
  Copy,
  Database,
  FileSpreadsheet,
  HelpCircle,
  Home,
  LayoutDashboard,
  LogIn,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  Music,
  Plus,
  Radio,
  Search,
  Settings,
  Shield,
  ShieldAlert,
  Sparkles,
  Trophy,
  User as UserIcon,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { PWAInstallButton } from './PWAInstallButton';

export type RouteKey =
  | 'home'
  | 'dashboard'
  | 'leaderboard'
  | 'members'
  | 'top3'
  | 'top10'
  | 'top20'
  | 'top50'
  | 'top100'
  | 'groups'
  | 'group-detail'
  | 'channel-detail'
  | 'analytics'
  | 'activity-logs'
  | 'firebase-status'
  | 'security'
  | 'reports'
  | 'broadcast'
  | 'tag-center'
  | 'ai-chat'
  | 'music'
  | 'bots'
  | 'clone-bots'
  | 'my-groups'
  | 'my-channels'
  | 'updates'
  | 'profile'
  | 'settings'
  | 'help'
  | 'admin'
  | 'login'
  | 'signup'
  | 'forgot-password';

interface LayoutProps {
  currentRoute: RouteKey;
  breadcrumb: string;
  onNavigate: (route: RouteKey) => void;
  onGlobalSearch: (query: string) => void;
  onOpenConnect: (mode?: 'group' | 'channel') => void;
  children: React.ReactNode;
}

interface NavItem {
  key: RouteKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  adminOnly?: boolean;
}

// All 15 ULTRA PRO MAX primary modules + preserved platform pages
const CORE_NAV: NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'leaderboard', label: 'Rankings', icon: Trophy },
  { key: 'members', label: 'Members', icon: UserCheck },
  { key: 'my-groups', label: 'Groups', icon: Users },
  { key: 'my-channels', label: 'Channels', icon: Radio },
];

const AUTOMATION_NAV: NavItem[] = [
  { key: 'bots', label: 'Bot Manager', icon: Bot },
  { key: 'clone-bots', label: 'Clone Bots', icon: Copy },
  { key: 'broadcast', label: 'Broadcast', icon: Megaphone },
  { key: 'tag-center', label: 'Tag All', icon: AtSign },
  { key: 'ai-chat', label: 'AI Assistant', icon: MessageSquare },
  { key: 'music', label: 'Music Studio', icon: Music },
];

const SYSTEM_NAV: NavItem[] = [
  { key: 'security', label: 'Security', icon: ShieldAlert },
  { key: 'analytics', label: 'Analytics', icon: BarChart3 },
  { key: 'activity-logs', label: 'Activity Logs', icon: Activity },
  { key: 'firebase-status', label: 'Firebase Status', icon: Database },
  { key: 'settings', label: 'Settings', icon: Settings },
];

const UTILITY_NAV: NavItem[] = [
  { key: 'home', label: 'Public Overview', icon: Home },
  { key: 'reports', label: 'Reports & CSV', icon: FileSpreadsheet },
  { key: 'profile', label: 'User Profile', icon: UserIcon },
  { key: 'help', label: 'Help Center', icon: HelpCircle },
  { key: 'updates', label: 'Roadmap & Updates', icon: Sparkles },
  { key: 'admin', label: 'Admin Panel', icon: Shield, adminOnly: true },
];

const MOBILE_BOTTOM_NAV: Array<{
  key: RouteKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'leaderboard', label: 'Rankings', icon: Trophy },
  { key: 'broadcast', label: 'Broadcast', icon: Megaphone },
  { key: 'ai-chat', label: 'KRISH AI', icon: MessageSquare },
];

export const Layout: React.FC<LayoutProps> = ({
  currentRoute,
  breadcrumb,
  onNavigate,
  onGlobalSearch,
  onOpenConnect,
  children,
}) => {
  const { user, profile, signOut, getIdToken } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    let active = true;
    const loadUnread = async () => {
      if (!user) {
        setUnreadCount(0);
        return;
      }
      try {
        const token = await getIdToken();
        const data = await apiRequest<{ unreadCount: number }>('/api/notifications', { token });
        if (active) setUnreadCount(data.unreadCount || 0);
      } catch {
        // Ignore silent badge refresh error
      }
    };
    loadUnread();
    return () => {
      active = false;
    };
  }, [user, getIdToken, currentRoute]);

  const isNavActive = (key: RouteKey) => {
    if (currentRoute === key) return true;
    if (
      key === 'leaderboard' &&
      ['top3', 'top10', 'top20', 'top50', 'top100', 'groups'].includes(currentRoute)
    ) {
      return true;
    }
    if (key === 'my-groups' && currentRoute === 'group-detail') return true;
    if (key === 'my-channels' && currentRoute === 'channel-detail') return true;
    return false;
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onGlobalSearch(searchInput.trim());
  };

  const renderNavSection = (title: string, items: NavItem[], onAfterClick?: () => void) => {
    const visible = items.filter((item) => !item.adminOnly || profile?.role === 'admin');
    if (visible.length === 0) return null;

    return (
      <div className="space-y-1">
        <p className="px-3 pb-1 text-[10px] font-bold tracking-[0.14em] text-slate-400/80 uppercase">
          {title}
        </p>
        {visible.map((item) => {
          const Icon = item.icon;
          const active = isNavActive(item.key);
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                onNavigate(item.key);
                onAfterClick?.();
              }}
              className={`group flex min-h-[38px] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-semibold transition-all duration-150 ${
                active
                  ? 'border border-cyan-400/35 bg-gradient-to-r from-violet-600/85 via-blue-600/80 to-cyan-600/75 text-white shadow-[0_8px_22px_-8px_rgba(37,99,235,0.8)]'
                  : 'border border-transparent text-slate-300 hover:border-white/10 hover:bg-white/[0.06] hover:text-white'
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 transition-colors ${
                  active ? 'text-cyan-200' : 'text-slate-400 group-hover:text-cyan-300'
                }`}
              />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="flex min-h-screen overflow-x-hidden text-slate-100">
      {/* Desktop Left Frosted Glass Sidebar */}
      <aside className="glass-sidebar sticky top-0 hidden h-screen w-64 shrink-0 flex-col lg:flex">
        {/* Preserved Brand Identity */}
        <button
          type="button"
          onClick={() => onNavigate('dashboard')}
          className="flex items-center gap-3 border-b border-white/10 px-4 py-4 text-left transition hover:bg-white/[0.03]"
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-300/30 bg-gradient-to-br from-violet-600 via-blue-600 to-cyan-500 text-white shadow-[0_10px_22px_-8px_rgba(56,189,248,0.75)]">
            <Trophy className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="font-display truncate text-[13px] font-bold tracking-tight text-white">
              KRISH GROUP RANKING PRO
            </p>
            <p className="ultra-gradient-text font-mono text-[10px] font-bold tracking-wider uppercase">
              ULTRA PRO MAX
            </p>
          </div>
        </button>

        {/* Scrollable Nav Groups (All 15 Requested Modules + Preserved Modules) */}
        <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
          {renderNavSection('Core Workspace', CORE_NAV)}
          {renderNavSection('Bots & Automation', AUTOMATION_NAV)}
          {renderNavSection('Security & Telemetry', SYSTEM_NAV)}
          {renderNavSection('Account & Resources', UTILITY_NAV)}
        </nav>

        {/* Footer Account Glass Card */}
        <div className="border-t border-white/10 p-3">
          <div className="mb-2">
            <PWAInstallButton />
          </div>
          {user && profile ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-white/12 bg-white/[0.04] px-3 py-2">
              <button
                type="button"
                onClick={() => onNavigate('profile')}
                className="min-w-0 flex-1 text-left"
              >
                <p className="truncate text-xs font-semibold text-white">
                  {profile.displayName || 'Operator'}
                </p>
                <p className="truncate font-mono text-[10px] text-cyan-300 uppercase">
                  {profile.role}
                </p>
              </button>
              <button
                type="button"
                onClick={() => signOut()}
                title="Sign out"
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/15 hover:text-rose-300"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('login')}
              className="glass-btn-primary flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In / Create Account
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Slide-Over Glass Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/75 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="glass-sidebar relative z-10 flex h-full w-72 flex-col shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-violet-600 via-blue-600 to-cyan-500 text-white">
                  <Trophy className="h-4 w-4" />
                </div>
                <div>
                  <p className="font-display text-xs font-bold text-white">
                    KRISH GROUP RANKING PRO
                  </p>
                  <p className="font-mono text-[10px] font-semibold text-cyan-300">
                    ULTRA PRO MAX
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-slate-300 hover:bg-white/10"
                aria-label="Close menu"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
              {renderNavSection('Core Workspace', CORE_NAV, () => setMobileMenuOpen(false))}
              {renderNavSection('Bots & Automation', AUTOMATION_NAV, () => setMobileMenuOpen(false))}
              {renderNavSection('Security & Telemetry', SYSTEM_NAV, () => setMobileMenuOpen(false))}
              {renderNavSection('Account & Resources', UTILITY_NAV, () => setMobileMenuOpen(false))}
            </nav>

            <div className="border-t border-white/10 p-3">
              {user && profile ? (
                <button
                  type="button"
                  onClick={() => {
                    signOut();
                    setMobileMenuOpen(false);
                  }}
                  className="glass-btn-secondary flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign Out ({profile.displayName})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onNavigate('login');
                    setMobileMenuOpen(false);
                  }}
                  className="glass-btn-primary flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  Sign In
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sticky Frosted Glass Top Bar */}
        <header className="glass-topbar sticky top-0 z-30 flex h-15 items-center justify-between gap-2 px-3 sm:gap-3 sm:px-5 lg:px-7">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl border border-white/15 bg-white/[0.05] text-slate-200 hover:bg-white/10 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-bold tracking-tight text-white sm:text-base">
                {breadcrumb}
              </p>
            </div>
          </div>

          {/* Search + Single Primary Action */}
          <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
            <form onSubmit={handleSearchSubmit} className="relative hidden md:block">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search verified groups…"
                className="glass-input w-56 rounded-xl py-1.5 pr-3 pl-8 text-xs lg:w-64"
              />
            </form>

            {user && (
              <button
                type="button"
                onClick={() => onNavigate('profile')}
                className="relative flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl border border-white/15 bg-white/[0.05] text-slate-200 transition hover:border-cyan-400/40 hover:text-cyan-200"
                title="Notification Center"
                aria-label="Notifications"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-gradient-to-r from-violet-600 to-cyan-500 px-1 text-[10px] font-bold text-white tabular-nums">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => onOpenConnect('group')}
              className="glass-btn-primary inline-flex min-h-[38px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-semibold"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Connect Telegram</span>
              <span className="sm:hidden">Connect</span>
            </button>
          </div>
        </header>

        {/* Main Workspace Canvas */}
        <main className="ultra-workspace mx-auto w-full max-w-[1400px] min-w-0 flex-1 px-3 py-5 pb-24 sm:px-5 sm:py-6 lg:px-7 lg:pb-10">
          {children}
        </main>
      </div>

      {/* Compact Mobile Bottom Navigation Bar (5 Tabs incl. Menu Drawer for all 15+ pages) */}
      <nav className="glass-bottom-nav fixed right-0 bottom-0 left-0 z-30 grid h-14 grid-cols-5 items-center px-1 lg:hidden">
        {MOBILE_BOTTOM_NAV.map((item) => {
          const Icon = item.icon;
          const active = isNavActive(item.key);
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onNavigate(item.key)}
              className={`flex flex-col items-center justify-center gap-0.5 rounded-lg py-1 text-[10px] font-semibold transition-colors ${
                active ? 'text-cyan-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          className="flex flex-col items-center justify-center gap-0.5 rounded-lg py-1 text-[10px] font-semibold text-slate-400 transition-colors hover:text-white"
        >
          <Menu className="h-4 w-4" />
          <span className="truncate">All 15+</span>
        </button>
      </nav>
    </div>
  );
};
