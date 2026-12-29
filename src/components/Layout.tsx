import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Award,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Cpu,
  Crown,
  Database,
  ExternalLink,
  FileSpreadsheet,
  Film,
  Flame,
  Gamepad2,
  Globe,
  Heart,
  HelpCircle,
  Home,
  KeyRound,
  Languages,
  LayoutDashboard,
  Link2,
  LogIn,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  Radio,
  Search,
  Settings,
  Share2,
  Shield,
  ShieldCheck,
  ShoppingBag,
  Smartphone,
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
  Wand2,
  X,
} from 'lucide-react';
import crownAvatar from '../assets/images/krish_avatar_crown_1796667193837.jpg';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { apiRequest } from '../lib/api';
import { PWAInstallButton } from './PWAInstallButton';
import { QuickCommandToolbar } from './QuickCommandToolbar';

export const BOT_ADD_TO_GROUP_URL = 'https://t.me/cchatfightbot?startgroup=true';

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
  | 'users'
  | 'user-detail'
  | 'today'
  | 'global-stats'
  | 'ai-recaps'
  | 'pro'
  | 'search'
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
  | 'subscriptions'
  | 'pic-work'
  | 'group-systems'
  | 'android-app'
  | 'message-control'
  | 'group-links'
  | 'ai-info'
  | 'member-info'
  | 'user-info'
  | 'group-growth';

interface LayoutProps {
  currentRoute: RouteKey;
  breadcrumb: string;
  onNavigate: (route: RouteKey) => void;
  onGlobalSearch: (query: string) => void;
  onOpenConnect: (mode?: 'group' | 'channel') => void;
  onOpenGuide?: () => void;
  children: React.ReactNode;
}

interface NavItem {
  key: RouteKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  adminOnly?: boolean;
  accent?: 'gold' | 'purple' | 'blue';
}

const PORTAL_NAV: Array<{ key: RouteKey; label: string }> = [
  { key: 'groups', label: 'Groups' },
  { key: 'users', label: 'Users' },
  { key: 'today', label: 'Today' },
  { key: 'global-stats', label: 'Global Stats' },
  { key: 'ai-recaps', label: 'AI Recaps' },
  { key: 'pro', label: 'Pro' },
  { key: 'search', label: 'Search' },
];

const OVERVIEW_NAV: NavItem[] = [
  { key: 'home', label: 'Live Leaderboard Hub', icon: Home, accent: 'gold' },
  { key: 'groups', label: 'Groups Leaderboard', icon: Trophy, accent: 'gold' },
  { key: 'users', label: 'Users Leaderboard', icon: Users, accent: 'blue' },
  { key: 'today', label: "Today's Activity", icon: Flame, accent: 'gold' },
  { key: 'global-stats', label: 'Global Statistics', icon: Globe, accent: 'blue' },
  { key: 'ai-recaps', label: 'AI Activity Recaps', icon: Sparkles, accent: 'blue' },
  { key: 'pro', label: 'Pro Features & VIP', icon: Crown, accent: 'gold' },
  { key: 'search', label: 'Search Groups & Users', icon: Search, accent: 'blue' },
  { key: 'dashboard', label: 'User Workspace', icon: LayoutDashboard, accent: 'blue' },
  { key: 'analytics', label: 'Analytics Deep Dive', icon: BarChart3, accent: 'blue' },
];

const MEDIA_TOOLS_NAV: NavItem[] = [
  { key: 'pic-work', label: 'Photo Studio & PIC WORK', icon: Wand2, accent: 'purple' },
  { key: 'android-app', label: 'Android App Hub', icon: Smartphone, accent: 'blue' },
  { key: 'video-center', label: 'Video Center', icon: Film, accent: 'blue' },
  { key: 'sticker-tools', label: 'Sticker Tools', icon: Sticker, accent: 'gold' },
  { key: 'subscriptions', label: 'VIP Subscriptions', icon: Sparkles, accent: 'gold' },
  { key: 'ai-assistant', label: 'AI Assistant', icon: MessageSquare, accent: 'purple' },
  { key: 'auto-delete', label: 'Auto-Delete & Media', icon: Trash2, accent: 'blue' },
  { key: 'donations', label: 'Telegram Stars', icon: Star, accent: 'gold' },
];

const WORKSPACE_NAV: NavItem[] = [
  { key: 'my-groups', label: 'Group Management', icon: Users, accent: 'gold' },
  { key: 'group-links', label: 'Group Links & Invites', icon: Link2, accent: 'gold' },
  { key: 'message-control', label: 'Message Control Center', icon: MessageSquare, accent: 'purple' },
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
  { key: 'groups', label: 'Groups', icon: Trophy },
  { key: 'users', label: 'Users', icon: Users },
  { key: 'today', label: 'Today', icon: Flame },
  { key: 'search', label: 'Search', icon: Search },
];

interface HeaderNotificationItem {
  id: number;
  type: string;
  title: string;
  message: string;
  linkPath: string | null;
  isRead: boolean;
  createdAt: string;
}

export const Layout: React.FC<LayoutProps> = ({
  currentRoute,
  breadcrumb,
  onNavigate,
  onGlobalSearch,
  onOpenConnect,
  onOpenGuide,
  children,
}) => {
  const { user, profile, signOut, getIdToken } = useAuth();
  const { lang, toggleLang, t, navLabel } = useLanguage();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [unreadCount, setUnreadCount] = useState(0);
  const [notificationsList, setNotificationsList] = useState<HeaderNotificationItem[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifBusy, setNotifBusy] = useState(false);
  const notifContainerRef = useRef<HTMLDivElement | null>(null);
  const [emblemFailed, setEmblemFailed] = useState(false);

  const fetchNotifications = useCallback(async () => {
    if (!user) {
      setUnreadCount(0);
      setNotificationsList([]);
      return;
    }
    try {
      const token = await getIdToken();
      const data = await apiRequest<{ items?: HeaderNotificationItem[]; unreadCount: number }>(
        '/api/notifications',
        { token }
      );
      setUnreadCount(data.unreadCount || 0);
      if (Array.isArray(data.items)) {
        setNotificationsList(data.items);
      }
    } catch {
      // Ignore silent badge refresh error
    }
  }, [user, getIdToken]);

  useEffect(() => {
    fetchNotifications();
  }, [fetchNotifications, currentRoute]);

  useEffect(() => {
    if (!notifOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (notifContainerRef.current && !notifContainerRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNotifOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [notifOpen]);

  const handleMarkOneRead = async (item: HeaderNotificationItem) => {
    if (!item.isRead) {
      try {
        const token = await getIdToken();
        await apiRequest(`/api/notifications/${item.id}/read`, { method: 'POST', token });
        setNotificationsList((prev) =>
          prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n))
        );
        setUnreadCount((c) => Math.max(0, c - 1));
      } catch {
        // Ignore non-blocking mark-read failure
      }
    }
    setNotifOpen(false);
    if (item.linkPath === '/messages') {
      onNavigate('message-control');
    } else if (item.linkPath === '/admin') {
      onNavigate('admin');
    } else if (item.linkPath === '/leaderboard') {
      onNavigate('leaderboard');
    } else {
      onNavigate('profile');
    }
  };

  const handleMarkAllRead = async () => {
    setNotifBusy(true);
    try {
      const token = await getIdToken();
      await apiRequest('/api/notifications/read-all', { method: 'POST', token });
      setNotificationsList((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
    } catch {
      // Ignore silent failure
    } finally {
      setNotifBusy(false);
    }
  };

  const isNavActive = (key: RouteKey) => {
    if (currentRoute === key) return true;
    if (
      (key === 'leaderboard' || key === 'groups') &&
      ['leaderboard', 'top3', 'top10', 'top20', 'top50', 'top100', 'groups', 'group-detail'].includes(
        currentRoute
      )
    ) {
      return true;
    }
    if ((key === 'users' || key === 'members') && ['users', 'members', 'user-detail'].includes(currentRoute)) {
      return true;
    }
    if (key === 'pro' && ['pro', 'subscriptions'].includes(currentRoute)) return true;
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
        <p className="px-3 pb-1 text-[10px] font-bold tracking-[0.14em] text-slate-500 uppercase">
          {title}
        </p>
        {visible.map((item) => {
          const Icon = item.icon;
          const active = isNavActive(item.key);
          const activeClasses =
            item.accent === 'gold'
              ? 'border border-amber-400/50 bg-gradient-to-r from-amber-500/20 via-amber-400/10 to-transparent text-amber-200'
              : 'border border-sky-400/50 bg-gradient-to-r from-sky-500/20 via-blue-500/10 to-transparent text-sky-200';
          const activeIconColor =
            item.accent === 'gold' ? 'text-amber-400' : 'text-sky-400';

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
                  : 'border border-transparent text-slate-400 hover:border-sky-500/20 hover:bg-white/[0.04] hover:text-white'
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${active ? activeIconColor : 'text-slate-500'}`}
              />
              <span className="truncate">{navLabel(item.key, item.label)}</span>
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="flex min-h-screen bg-[#050a18] text-[#f8fafc] ultra-workspace">
      {/* Desktop Left Sidebar */}
      <aside className="sticky top-0 hidden h-screen w-66 shrink-0 flex-col glass-sidebar lg:flex">
        {/* Brand */}
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="flex items-center gap-3 border-b border-sky-400/15 bg-gradient-to-r from-[#0b142c] via-[#081024] to-[#060c1d] px-5 py-4 text-left"
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-amber-400/50 bg-gradient-to-br from-amber-500/20 via-blue-600/20 to-[#081024] text-amber-400">
            {!emblemFailed ? (
              <img
                src={crownAvatar}
                alt="KRISH GROUP RANKING PRO"
                referrerPolicy="no-referrer"
                onError={() => setEmblemFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <Trophy className="h-5 w-5" />
            )}
          </div>
          <div className="min-w-0">
            <p className="font-mono text-[10px] font-bold tracking-wider text-amber-300">
              ୨୧ KRISH GROUP ୨୧
            </p>
            <p className="font-display truncate text-xs font-extrabold tracking-tight text-white">
              KRISH GROUP RANKING PRO
            </p>
          </div>
        </button>

        {/* Nav Groups */}
        <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
          {renderNavSection('Live Portal', OVERVIEW_NAV)}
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
              className="rounded-xl border border-sky-400/25 bg-[#0c142a] p-2 text-slate-200 hover:border-amber-400/50 hover:text-amber-300 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-bold text-white sm:text-base lg:hidden">
                {breadcrumb}
              </p>
            </div>
            {/* Desktop Top Navigation Links */}
            <nav className="hidden lg:flex items-center gap-1" aria-label="Primary navigation">
              {PORTAL_NAV.map((item) => {
                const active = isNavActive(item.key);
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => onNavigate(item.key)}
                    className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                      active
                        ? 'bg-sky-500/20 text-amber-300 border border-amber-400/35'
                        : 'text-slate-300 border border-transparent hover:bg-white/[0.05] hover:text-white'
                    }`}
                  >
                    {navLabel(item.key, item.label)}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Search + Actions */}
          <div className="flex items-center gap-2 shrink-0">
            <form onSubmit={handleSearchSubmit} className="relative hidden md:block">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={t('Search groups, @users, ID…', 'ग्रुप, @यूज़र या ID खोजें…')}
                className="glass-input w-44 rounded-xl py-1.5 pr-3 pl-8 text-xs xl:w-52"
              />
            </form>

            <button
              type="button"
              onClick={() => toggleLang()}
              title={t('Switch to Hindi (हिंदी)', 'अंग्रेज़ी में बदलें (English)')}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-sky-400/25 bg-[#0d1630] px-2.5 py-1.5 font-mono text-[11px] font-bold text-sky-200 transition-colors hover:border-amber-400/45 hover:text-amber-300"
            >
              <Languages className="h-3.5 w-3.5 text-sky-400" />
              <span>{lang === 'en' ? 'EN' : 'हि'}</span>
            </button>

            {onOpenGuide && (
              <button
                type="button"
                onClick={onOpenGuide}
                title={t('Beginner Guide', 'शुरुआती गाइड')}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-sky-400/25 bg-[#0d1630] px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition-colors hover:border-amber-400/45 hover:text-amber-300"
              >
                <BookOpen className="h-3.5 w-3.5 text-amber-300" />
                <span className="hidden xl:inline">{t('Guide', 'गाइड')}</span>
              </button>
            )}

            {user && (
              <div ref={notifContainerRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    const next = !notifOpen;
                    setNotifOpen(next);
                    if (next) fetchNotifications();
                  }}
                  className="relative rounded-xl border border-sky-400/25 bg-[#0d1630] p-2 text-slate-200 transition-colors hover:border-sky-400/60 hover:text-sky-300"
                  title="Notification Center"
                  aria-label="Notifications"
                  aria-expanded={notifOpen}
                >
                  <Bell className="h-4 w-4" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-bold text-slate-950 tabular-nums">
                      {unreadCount > 9 ? '9+' : unreadCount}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="glass-panel absolute right-0 top-12 z-50 w-80 rounded-2xl p-4 sm:w-96">
                    <div className="mb-3 flex items-center justify-between border-b border-white/10 pb-2.5">
                      <div>
                        <p className="font-display text-sm font-bold text-white">Notifications</p>
                        <p className="font-mono text-[11px] text-slate-400 tabular-nums">
                          {unreadCount} unread alert{unreadCount === 1 ? '' : 's'}
                        </p>
                      </div>
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          disabled={notifBusy}
                          onClick={handleMarkAllRead}
                          className="text-xs font-semibold text-amber-300 hover:text-amber-200 disabled:opacity-50"
                        >
                          {notifBusy ? 'Marking...' : 'Mark all read'}
                        </button>
                      )}
                    </div>

                    {notificationsList.length === 0 ? (
                      <p className="py-6 text-center text-xs text-slate-400">
                        No notifications yet. Activity alerts appear here automatically.
                      </p>
                    ) : (
                      <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                        {notificationsList.slice(0, 8).map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => handleMarkOneRead(item)}
                            className={`w-full rounded-xl border p-2.5 text-left transition-colors ${
                              item.isRead
                                ? 'border-white/5 bg-white/[0.02] hover:bg-white/[0.05]'
                                : 'border-sky-400/35 bg-sky-500/10 hover:bg-sky-500/15'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-xs font-semibold text-white">{item.title}</p>
                              {!item.isRead && (
                                <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                              )}
                            </div>
                            <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-300">
                              {item.message}
                            </p>
                            <p className="mt-1 font-mono text-[10px] text-slate-500 tabular-nums">
                              {new Date(item.createdAt).toLocaleString()}
                            </p>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="mt-3 border-t border-white/10 pt-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setNotifOpen(false);
                          onNavigate('profile');
                        }}
                        className="w-full rounded-xl border border-white/10 bg-white/[0.04] py-2 text-center text-xs font-semibold text-sky-300 transition-colors hover:bg-white/[0.08]"
                      >
                        Open Notification History
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <a
              href={BOT_ADD_TO_GROUP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="glass-btn-primary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-bold"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">ADD KRISH TO GROUP</span>
              <span className="sm:hidden">Add Bot</span>
            </a>
          </div>
        </header>

        {/* Main Workspace */}
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 pb-24 lg:px-7 lg:pb-10">
          {!['login', 'signup', 'forgot-password'].includes(currentRoute) && (
            <QuickCommandToolbar currentRoute={currentRoute} onNavigate={onNavigate} />
          )}
          <div key={currentRoute} className="page-transition-enter">
            {children}
          </div>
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
