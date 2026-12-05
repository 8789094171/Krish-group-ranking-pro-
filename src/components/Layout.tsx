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
  Film,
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
  Music,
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
  Sticker,
  Target,
  Terminal,
  Trash2,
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
  | 'music'
  | 'video-center'
  | 'sticker-tools'
  | 'auto-delete'
  | 'donations'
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
  | 'owner-panel'
  | 'telegram-settings'
  | 'database-health'
  | 'login'
  | 'signup'
  | 'forgot-password'
  | 'subscriptions';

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
  accent?: 'gold' | 'purple' | 'blue';
}

const OVERVIEW_NAV: NavItem[] = [
  { key: 'home', label: 'Home Dashboard', icon: Home, accent: 'gold' },
  { key: 'dashboard', label: 'User Workspace', icon: LayoutDashboard, accent: 'blue' },
  { key: 'leaderboard', label: 'Group Ranking', icon: Trophy, accent: 'gold' },
  { key: 'members', label: 'Member Ranking', icon: Users, accent: 'purple' },
  { key: 'analytics', label: 'Statistics', icon: BarChart3, accent: 'blue' },
];

const MEDIA_TOOLS_NAV: NavItem[] = [
  { key: 'music', label: 'Music Center', icon: Music, accent: 'purple' },
  { key: 'video-center', label: 'Video Center', icon: Film, accent: 'blue' },
  { key: 'sticker-tools', label: 'Sticker Tools', icon: Sticker, accent: 'gold' },
  { key: 'subscriptions', label: 'Kawaii Subscriptions', icon: Sparkles, accent: 'gold' },
  { key: 'ai-assistant', label: 'AI Assistant', icon: MessageSquare, accent: 'purple' },
  { key: 'auto-delete', label: 'Auto-Delete & Media', icon: Trash2, accent: 'blue' },
  { key: 'donations', label: 'Telegram Stars', icon: Star, accent: 'gold' },
];

const WORKSPACE_NAV: NavItem[] = [
  { key: 'my-groups', label: 'Group Management', icon: Users, accent: 'gold' },
  { key: 'all-free', label: 'ALL FREE Manager', icon: Crown, accent: 'gold' },
  { key: 'security-center', label: 'Security Center', icon: ShieldCheck, accent: 'blue' },
  { key: 'broadcast', label: 'Broadcast Center', icon: Megaphone, accent: 'purple' },
  { key: 'my-channels', label: 'Channel Broadcast', icon: Radio, accent: 'blue' },
  { key: 'bots', label: 'Clone Bot Manager', icon: Bot, accent: 'purple' },
  { key: 'ai-studio', label: 'AI Bot Studio', icon: Sparkles, accent: 'purple' },
  { key: 'growth-center', label: 'Growth Center', icon: UserPlus, accent: 'gold' },
  { key: 'promotion-center', label: 'Promotion Center', icon: Megaphone, accent: 'blue' },
  { key: 'xp-levels', label: 'XP & Levels', icon: Star, accent: 'gold' },
  { key: 'automation-center', label: 'Automation Center', icon: Cpu, accent: 'blue' },
  { key: 'reports', label: 'Reports & Snapshots', icon: FileSpreadsheet, accent: 'blue' },
  { key: 'bot-logs', label: 'Bot Logs', icon: Terminal, accent: 'purple' },
];

const ARENA_NAV: NavItem[] = [
  { key: 'arena', label: 'Arena Dashboard', icon: Trophy, accent: 'gold' },
  { key: 'gaming-center', label: 'Gaming Center (50+ Games)', icon: Gamepad2, accent: 'purple' },
  { key: 'couple-zone', label: 'Couple & Duo Zone', icon: Heart, accent: 'purple' },
  { key: 'arena-missions', label: 'Daily & Weekly Missions', icon: Target, accent: 'blue' },
  { key: 'arena-trophies', label: 'Trophy Case', icon: Award, accent: 'gold' },
  { key: 'arena-shop', label: 'XP Vault & Shop', icon: ShoppingBag, accent: 'gold' },
  { key: 'arena-public', label: 'Public Profile', icon: Share2, accent: 'blue' },
  { key: 'arena-games', label: 'Arena Arcade', icon: Gamepad2, accent: 'purple' },
  { key: 'arena-recap', label: 'Gemini AI Recap', icon: Sparkles, accent: 'purple' },
];

const ACCOUNT_NAV: NavItem[] = [
  { key: 'command-center', label: 'Help & Commands', icon: Terminal, accent: 'gold' },
  { key: 'help', label: 'Bot Setup Guide', icon: HelpCircle, accent: 'blue' },
  { key: 'telegram-settings', label: 'Telegram Bot Settings', icon: KeyRound, accent: 'purple' },
  { key: 'settings', label: 'Settings', icon: Settings, accent: 'blue' },
  { key: 'profile', label: 'User Profile', icon: UserIcon, accent: 'gold' },
  { key: 'system-health', label: 'System Health', icon: Activity, accent: 'blue' },
  { key: 'updates', label: 'Future Updates', icon: Sparkles, accent: 'purple' },
  { key: 'admin', label: 'Admin Panel', icon: Shield, adminOnly: true, accent: 'gold' },
  { key: 'owner-panel', label: 'Owner Panel', icon: Crown, adminOnly: true, accent: 'gold' },
  { key: 'database-health', label: 'Database Health', icon: Database, adminOnly: true, accent: 'blue' },
];

const MOBILE_BOTTOM_NAV: Array<{
  key: RouteKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'home', label: 'Home', icon: Home },
  { key: 'leaderboard', label: 'Ranks', icon: Trophy },
  { key: 'music', label: 'Music', icon: Music },
  { key: 'video-center', label: 'Video', icon: Film },
  { key: 'command-center', label: 'Commands', icon: Terminal },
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
        <p className="px-3 pb-1 text-[10px] font-bold tracking-[0.14em] text-zinc-500 uppercase">
          {title}
        </p>
        {visible.map((item) => {
          const Icon = item.icon;
          const active = isNavActive(item.key);
          const activeClasses =
            item.accent === 'purple'
              ? 'border border-purple-400/50 bg-gradient-to-r from-purple-500/25 via-purple-500/10 to-transparent text-purple-200 shadow-[0_0_20px_-6px_rgba(168,85,247,0.5)]'
              : item.accent === 'blue'
              ? 'border border-sky-400/50 bg-gradient-to-r from-sky-500/25 via-sky-500/10 to-transparent text-sky-200 shadow-[0_0_20px_-6px_rgba(56,189,248,0.45)]'
              : 'border border-amber-400/50 bg-gradient-to-r from-amber-500/25 via-amber-400/10 to-transparent text-amber-200 shadow-[0_0_20px_-6px_rgba(245,196,81,0.45)]';
          const activeIconColor =
            item.accent === 'purple'
              ? 'text-purple-400'
              : item.accent === 'blue'
              ? 'text-sky-400'
              : 'text-amber-400';

          return (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                onNavigate(item.key);
                onAfterClick?.();
              }}
              className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-semibold transition-all duration-150 ${
                active
                  ? activeClasses
                  : 'border border-transparent text-zinc-400 hover:border-purple-500/20 hover:bg-white/[0.04] hover:text-zinc-100'
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${active ? activeIconColor : 'text-zinc-500'}`}
              />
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
      <aside className="sticky top-0 hidden h-screen w-66 shrink-0 flex-col glass-sidebar lg:flex">
        {/* Brand */}
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="flex items-center gap-3 border-b border-amber-400/15 bg-gradient-to-r from-[#0d0c14] via-[#090910] to-[#0b0b12] px-5 py-4 text-left"
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-400/50 bg-gradient-to-br from-amber-500/25 via-purple-600/20 to-[#0b0b12] text-amber-400 shadow-[0_0_22px_rgba(245,196,81,0.28)]">
            <Trophy className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="font-display truncate text-xs font-extrabold tracking-tight text-white">
              KRISH GROUP RANKING PRO
            </p>
            <p className="font-mono text-[10px] font-semibold tracking-wide text-transparent bg-clip-text bg-gradient-to-r from-amber-300 via-sky-400 to-purple-400">
              NEON EDITION · LIVE
            </p>
          </div>
        </button>

        {/* Nav Groups */}
        <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
          {renderNavSection('Overview', OVERVIEW_NAV)}
          {renderNavSection('Media, AI & Stars', MEDIA_TOOLS_NAV)}
          {renderNavSection('Group & Growth Studio', WORKSPACE_NAV)}
          {renderNavSection('Arena Gaming', ARENA_NAV)}
          {renderNavSection('Commands & System', ACCOUNT_NAV)}
        </nav>

        {/* Footer Account Card */}
        <div className="border-t border-amber-400/15 bg-[#08080e]/90 p-3">
          <div className="mb-2">
            <PWAInstallButton />
          </div>
          {user && profile ? (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-purple-500/25 bg-[#10101a]/90 px-3 py-2 shadow-inner">
              <button
                type="button"
                onClick={() => onNavigate('profile')}
                className="min-w-0 flex-1 text-left"
              >
                <p className="truncate text-xs font-semibold text-white">
                  {profile.displayName}
                </p>
                <p className="truncate font-mono text-[10px] font-semibold text-amber-300">
                  {profile.role.toUpperCase()}
                </p>
              </button>
              <button
                type="button"
                onClick={() => signOut()}
                title="Sign out"
                className="rounded-lg border border-transparent p-1.5 text-zinc-400 transition-colors hover:border-purple-400/40 hover:bg-purple-500/15 hover:text-amber-300"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('login')}
              className="glass-btn-primary flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-xs font-bold"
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
            className="fixed inset-0 bg-black/75 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 flex h-full w-76 flex-col border-r border-amber-400/25 bg-[#08080f] text-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-amber-400/20 px-4 py-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-amber-400/45 bg-gradient-to-br from-amber-500/20 to-purple-600/20 text-amber-400">
                  <Trophy className="h-4 w-4" />
                </div>
                <span className="font-display text-xs font-bold text-white">
                  KRISH GROUP RANKING PRO
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
              {renderNavSection('Overview', OVERVIEW_NAV, () => setMobileMenuOpen(false))}
              {renderNavSection('Media, AI & Stars', MEDIA_TOOLS_NAV, () => setMobileMenuOpen(false))}
              {renderNavSection('Group & Growth Studio', WORKSPACE_NAV, () => setMobileMenuOpen(false))}
              {renderNavSection('Arena Gaming', ARENA_NAV, () => setMobileMenuOpen(false))}
              {renderNavSection('Commands & System', ACCOUNT_NAV, () => setMobileMenuOpen(false))}
            </nav>

            <div className="border-t border-amber-400/15 p-3">
              {user && profile ? (
                <button
                  type="button"
                  onClick={() => {
                    signOut();
                    setMobileMenuOpen(false);
                  }}
                  className="glass-btn-secondary flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold"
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
                  className="glass-btn-primary flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-bold"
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
              className="rounded-xl border border-purple-500/30 bg-[#10101a] p-2 text-zinc-300 hover:border-amber-400/50 hover:text-amber-300 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-bold text-white sm:text-base">
                {breadcrumb}
              </p>
            </div>
          </div>

          {/* Search + Actions */}
          <div className="flex items-center gap-2 sm:gap-3">
            <form onSubmit={handleSearchSubmit} className="relative hidden md:block">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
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
                className="relative rounded-xl border border-purple-500/30 bg-[#11111d] p-2 text-zinc-300 transition-colors hover:border-sky-400/60 hover:text-sky-300"
                title="Notification Center"
                aria-label="Notifications"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-gradient-to-r from-amber-400 to-purple-500 px-1 text-[10px] font-bold text-black tabular-nums">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => onOpenConnect('group')}
              className="glass-btn-primary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-bold"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Connect Telegram</span>
              <span className="sm:hidden">Connect</span>
            </button>
          </div>
        </header>

        {/* Main Workspace */}
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 pb-24 lg:px-7 lg:pb-10">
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
              className={`flex flex-col items-center gap-0.5 rounded-xl px-3 py-1 text-[10px] font-semibold transition-colors ${
                active
                  ? 'bg-amber-500/15 text-amber-300'
                  : 'text-zinc-500 hover:text-zinc-300'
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
