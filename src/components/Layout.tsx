import React, { useEffect, useState } from 'react';
import {
  Activity,
  Award,
  BarChart3,
  Bell,
  Bot,
  Cpu,
  Crown,
  Database,
  FileSpreadsheet,
  Gamepad2,
  Heart,
  HelpCircle,
  Home,
  KeyRound,
  LayoutDashboard,
  LogIn,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  Plus,
  Radio,
  Search,
  Settings,
  Share2,
  Shield,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Star,
  Target,
  Terminal,
  Trophy,
  User as UserIcon,
  UserPlus,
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
  | 'top3'
  | 'top10'
  | 'top20'
  | 'top50'
  | 'top100'
  | 'groups'
  | 'group-detail'
  | 'channel-detail'
  | 'analytics'
  | 'reports'
  | 'broadcast'
  | 'bots'
  | 'bot-logs'
  | 'ai-studio'
  | 'my-groups'
  | 'my-channels'
  | 'growth-center'
  | 'promotion-center'
  | 'members'
  | 'arena'
  | 'arena-missions'
  | 'arena-trophies'
  | 'arena-shop'
  | 'arena-public'
  | 'arena-games'
  | 'arena-recap'
  | 'gaming-center'
  | 'couple-zone'
  | 'updates'
  | 'xp-levels'
  | 'tournament-center'
  | 'automation-center'
  | 'command-center'
  | 'security-center'
  | 'all-free'
  | 'system-health'
  | 'ai-assistant'
  | 'profile'
  | 'settings'
  | 'help'
  | 'admin'
  | 'telegram-settings'
  | 'database-health'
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

const OVERVIEW_NAV: NavItem[] = [
  { key: 'home', label: 'Home', icon: Home },
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'leaderboard', label: 'Leaderboard', icon: Trophy },
  { key: 'members', label: 'Member Rankings', icon: Users },
];

const ARENA_NAV: NavItem[] = [
  { key: 'arena', label: 'Arena Dashboard', icon: Trophy },
  { key: 'gaming-center', label: 'Gaming Center (50+ Games)', icon: Gamepad2 },
  { key: 'couple-zone', label: 'Couple & Duo Zone', icon: Heart },
  { key: 'arena-missions', label: 'Daily & Weekly Missions', icon: Target },
  { key: 'arena-trophies', label: 'Trophy Case', icon: Award },
  { key: 'arena-shop', label: 'XP Vault & Shop', icon: ShoppingBag },
  { key: 'arena-public', label: 'Public Profile', icon: Share2 },
  { key: 'arena-games', label: 'Arena Arcade', icon: Gamepad2 },
  { key: 'arena-recap', label: 'Gemini AI Recap', icon: Sparkles },
];

const WORKSPACE_NAV: NavItem[] = [
  { key: 'growth-center', label: 'Growth Center', icon: UserPlus },
  { key: 'promotion-center', label: 'Promotion Center', icon: Megaphone },
  { key: 'broadcast', label: 'Broadcast Center', icon: Megaphone },
  { key: 'bots', label: 'Bot Manager', icon: Bot },
  { key: 'telegram-settings', label: 'Telegram Bot Settings', icon: KeyRound },
  { key: 'ai-studio', label: 'AI Bot Studio', icon: Sparkles },
  { key: 'ai-assistant', label: 'AI Assistant', icon: MessageSquare },
  { key: 'xp-levels', label: 'XP & Levels', icon: Star },
  { key: 'tournament-center', label: 'Tournament Center', icon: Trophy },
  { key: 'automation-center', label: 'Automation Center', icon: Cpu },
  { key: 'command-center', label: 'Command Center', icon: Terminal },
  { key: 'security-center', label: 'Security Center', icon: ShieldCheck },
  { key: 'all-free', label: 'ALL FREE Manager', icon: Crown },
  { key: 'system-health', label: 'System Health', icon: Activity },
  { key: 'bot-logs', label: 'Bot Logs', icon: Terminal },
  { key: 'my-groups', label: 'My Groups', icon: Users },
  { key: 'my-channels', label: 'My Channels', icon: Radio },
  { key: 'analytics', label: 'Analytics', icon: BarChart3 },
  { key: 'reports', label: 'Reports', icon: FileSpreadsheet },
];

const ACCOUNT_NAV: NavItem[] = [
  { key: 'profile', label: 'User Profile', icon: UserIcon },
  { key: 'settings', label: 'Settings', icon: Settings },
  { key: 'help', label: 'Help Center', icon: HelpCircle },
  { key: 'updates', label: 'Future Updates', icon: Sparkles },
  { key: 'admin', label: 'Admin Panel', icon: Shield, adminOnly: true },
  { key: 'database-health', label: 'Database Health', icon: Database, adminOnly: true },
];

const MOBILE_BOTTOM_NAV: Array<{
  key: RouteKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'home', label: 'Home', icon: Home },
  { key: 'leaderboard', label: 'Ranks', icon: Trophy },
  { key: 'broadcast', label: 'Broadcast', icon: Megaphone },
  { key: 'my-groups', label: 'Groups', icon: Users },
  { key: 'profile', label: 'Profile', icon: UserIcon },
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
        <p className="px-3 pb-1 text-[10px] font-bold tracking-wider text-neutral-400 uppercase">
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
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] font-semibold transition-colors ${
                active
                  ? 'border border-amber-400/45 bg-gradient-to-r from-amber-500/20 via-amber-400/12 to-transparent text-amber-300 shadow-xs'
                  : 'text-zinc-400 hover:bg-amber-500/10 hover:text-amber-200'
              }`}
            >
              <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-amber-400' : 'text-zinc-500'}`} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="flex min-h-screen bg-[#060609] text-[#f8fafc] ultra-workspace">
      {/* Desktop Left Sidebar */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col glass-sidebar lg:flex">
        {/* Brand */}
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="flex items-center gap-3 border-b border-amber-400/15 bg-[#09090d] px-5 py-4 text-left"
        >
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-400/40 bg-gradient-to-br from-amber-500/20 to-[#0b0b10] text-amber-400 shadow-[0_0_18px_rgba(212,175,55,0.22)]">
            <Trophy className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <p className="font-display truncate text-xs font-bold tracking-tight text-white">
              KRISH GROUP RANKING PRO
            </p>
            <p className="font-mono text-[10px] font-semibold text-amber-400">BLACK &amp; GOLD · LIVE</p>
          </div>
        </button>

        {/* Nav Groups */}
        <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
          {renderNavSection('Overview', OVERVIEW_NAV)}
          {renderNavSection('Arena Gaming', ARENA_NAV)}
          {renderNavSection('Platform Modules', WORKSPACE_NAV)}
          {renderNavSection('Account & Admin', ACCOUNT_NAV)}
        </nav>

        {/* Footer Account Card */}
        <div className="border-t border-neutral-200 p-3">
          <div className="mb-2">
            <PWAInstallButton />
          </div>
          {user && profile ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2">
              <button
                type="button"
                onClick={() => onNavigate('profile')}
                className="min-w-0 flex-1 text-left"
              >
                <p className="truncate text-xs font-semibold text-neutral-900">
                  {profile.displayName}
                </p>
                <p className="truncate text-[11px] text-neutral-500">
                  {profile.role.toUpperCase()}
                </p>
              </button>
              <button
                type="button"
                onClick={() => signOut()}
                title="Sign out"
                className="rounded-md p-1.5 text-neutral-500 hover:bg-red-50 hover:text-red-600"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('login')}
              className="glass-btn-primary flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-bold"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In / Create Account
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-neutral-950/50 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 flex h-full w-72 flex-col bg-[#080912] text-white shadow-xl">
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-amber-400/35 bg-gradient-to-br from-[#14172b] to-[#0D1021] text-amber-400">
                  <Trophy className="h-4 w-4" />
                </div>
                <span className="font-display text-xs font-bold text-white">
                  KRISH GROUP RANKING PRO
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
              {renderNavSection('Overview', OVERVIEW_NAV, () => setMobileMenuOpen(false))}
              {renderNavSection('Arena Gaming', ARENA_NAV, () => setMobileMenuOpen(false))}
              {renderNavSection('Platform Modules', WORKSPACE_NAV, () => setMobileMenuOpen(false))}
              {renderNavSection('Account & Admin', ACCOUNT_NAV, () => setMobileMenuOpen(false))}
            </nav>

            <div className="border-t border-amber-400/15 p-3">
              {user && profile ? (
                <button
                  type="button"
                  onClick={() => {
                    signOut();
                    setMobileMenuOpen(false);
                  }}
                  className="glass-btn-secondary flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold"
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
                  className="glass-btn-primary flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-bold"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  Sign In
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sticky Top Header */}
        <header className="sticky top-0 z-30 flex h-15 items-center justify-between gap-3 glass-topbar px-4 lg:px-7">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg border border-neutral-200 p-2 text-neutral-600 hover:bg-neutral-50 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-bold text-neutral-900 sm:text-base">
                {breadcrumb}
              </p>
            </div>
          </div>

          {/* Search + Actions */}
          <div className="flex items-center gap-2 sm:gap-3">
            <form onSubmit={handleSearchSubmit} className="relative hidden md:block">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search verified groups…"
                className="w-56 rounded-lg border border-neutral-200 bg-neutral-50 py-1.5 pr-3 pl-8 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-red-600 focus:bg-white focus:outline-none lg:w-64"
              />
            </form>

            {user && (
              <button
                type="button"
                onClick={() => onNavigate('profile')}
                className="relative rounded-lg border border-neutral-200 bg-white p-2 text-neutral-600 hover:border-red-200 hover:text-red-600"
                title="Notification Center"
                aria-label="Notifications"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white tabular-nums">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => onOpenConnect('group')}
              className="glass-btn-primary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-bold"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Connect Telegram</span>
              <span className="sm:hidden">Connect</span>
            </button>
          </div>
        </header>

        {/* Main Workspace */}
        <main className="mx-auto w-full max-w-[1380px] flex-1 px-4 py-6 pb-24 lg:px-7 lg:pb-10">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav className="fixed right-0 bottom-0 left-0 z-30 flex items-center justify-around glass-bottom-nav px-1 py-1.5 lg:hidden">
        {MOBILE_BOTTOM_NAV.map((item) => {
          const Icon = item.icon;
          const active = isNavActive(item.key);
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onNavigate(item.key)}
              className={`flex flex-col items-center gap-0.5 rounded-lg px-3 py-1 text-[10px] font-semibold ${
                active ? 'text-amber-400' : 'text-zinc-500'
              }`}
            >
              <Icon className="h-4.5 w-4.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
