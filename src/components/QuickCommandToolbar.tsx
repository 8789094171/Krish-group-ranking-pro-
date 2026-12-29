import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Award,
  Ban,
  BarChart3,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Flame,
  Link2Off,
  Lock,
  Medal,
  PinOff,
  ShieldAlert,
  ShieldBan,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  Trophy,
  Unlock,
  VolumeX,
  Waves,
  X,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import type { RouteKey } from './Layout';

export type QuickCommandCategory = 'all' | 'moderation' | 'ranking';

export interface QuickCommandItem {
  id: string;
  command: string;
  category: 'moderation' | 'ranking';
  roleLabel: 'Group Admin' | 'Public';
  acceptsTarget: boolean;
  defaultArg: string;
  route: RouteKey;
  routeLabelEn: string;
  routeLabelHi: string;
  descEn: string;
  descHi: string;
  icon: React.ComponentType<{ className?: string }>;
}

const COLLAPSE_STORAGE_KEY = 'krish_quick_toolbar_collapsed';
const BOT_OPEN_URL = 'https://t.me/cchatfightbot';

export const QUICK_COMMANDS: QuickCommandItem[] = [
  {
    id: 'ban',
    command: '/ban',
    category: 'moderation',
    roleLabel: 'Group Admin',
    acceptsTarget: true,
    defaultArg: '@user spam',
    route: 'security-center',
    routeLabelEn: 'Security Center',
    routeLabelHi: 'सिक्योरिटी सेंटर',
    descEn: 'Ban user from the Telegram group',
    descHi: 'यूज़र को ग्रुप से बैन करें',
    icon: Ban,
  },
  {
    id: 'mute',
    command: '/mute',
    category: 'moderation',
    roleLabel: 'Group Admin',
    acceptsTarget: true,
    defaultArg: '@user 30m',
    route: 'message-control',
    routeLabelEn: 'Message Control',
    routeLabelHi: 'मैसेज कंट्रोल',
    descEn: 'Mute member temporarily in chat',
    descHi: 'सदस्य को अस्थायी म्यूट करें',
    icon: VolumeX,
  },
  {
    id: 'warn',
    command: '/warn',
    category: 'moderation',
    roleLabel: 'Group Admin',
    acceptsTarget: true,
    defaultArg: '@user rules',
    route: 'security-center',
    routeLabelEn: 'Security Center',
    routeLabelHi: 'सिक्योरिटी सेंटर',
    descEn: 'Issue moderation warning strike',
    descHi: 'यूज़र को चेतावनी स्ट्राइक दें',
    icon: AlertTriangle,
  },
  {
    id: 'purge',
    command: '/purge',
    category: 'moderation',
    roleLabel: 'Group Admin',
    acceptsTarget: true,
    defaultArg: '20',
    route: 'auto-delete',
    routeLabelEn: 'Auto-Delete',
    routeLabelHi: 'ऑटो-डिलीट',
    descEn: 'Bulk delete recent group messages',
    descHi: 'हाल के मैसेज एक साथ हटाएं',
    icon: Trash2,
  },
  {
    id: 'lock',
    command: '/lock',
    category: 'moderation',
    roleLabel: 'Group Admin',
    acceptsTarget: true,
    defaultArg: 'all',
    route: 'message-control',
    routeLabelEn: 'Message Control',
    routeLabelHi: 'मैसेज कंट्रोल',
    descEn: 'Lock media, links, or all chat types',
    descHi: 'मीडिया, लिंक या सभी चैट लॉक करें',
    icon: Lock,
  },
  {
    id: 'unlock',
    command: '/unlock',
    category: 'moderation',
    roleLabel: 'Group Admin',
    acceptsTarget: true,
    defaultArg: 'all',
    route: 'message-control',
    routeLabelEn: 'Message Control',
    routeLabelHi: 'मैसेज कंट्रोल',
    descEn: 'Unlock restricted chat permissions',
    descHi: 'चैट पर लगे लॉक हटाएं',
    icon: Unlock,
  },
  {
    id: 'unpinall',
    command: '/unpinall',
    category: 'moderation',
    roleLabel: 'Group Admin',
    acceptsTarget: false,
    defaultArg: '',
    route: 'my-groups',
    routeLabelEn: 'Group Studio',
    routeLabelHi: 'ग्रुप स्टूडियो',
    descEn: 'Unpin all pinned group messages',
    descHi: 'ग्रुप के सभी पिन मैसेज हटाएं',
    icon: PinOff,
  },
  {
    id: 'antispam',
    command: '/antispam',
    category: 'moderation',
    roleLabel: 'Group Admin',
    acceptsTarget: true,
    defaultArg: 'on',
    route: 'my-groups',
    routeLabelEn: 'Group Studio',
    routeLabelHi: 'ग्रुप स्टूडियो',
    descEn: 'Enable or tune anti-spam filtering',
    descHi: 'एंटी-स्पैम फिल्टर चालू या सेट करें',
    icon: ShieldAlert,
  },
  {
    id: 'antiflood',
    command: '/antiflood',
    category: 'moderation',
    roleLabel: 'Group Admin',
    acceptsTarget: true,
    defaultArg: 'on',
    route: 'my-groups',
    routeLabelEn: 'Group Studio',
    routeLabelHi: 'ग्रुप स्टूडियो',
    descEn: 'Protect group from rapid spam bursts',
    descHi: 'तेज़ फ्लड स्पैम से ग्रुप बचाएं',
    icon: Waves,
  },
  {
    id: 'antilink',
    command: '/antilink',
    category: 'moderation',
    roleLabel: 'Group Admin',
    acceptsTarget: true,
    defaultArg: 'on',
    route: 'security-center',
    routeLabelEn: 'Security Center',
    routeLabelHi: 'सिक्योरिटी सेंटर',
    descEn: 'Auto-remove unauthorized invite links',
    descHi: 'बिना अनुमति लिंक ऑटो-हटाएं',
    icon: Link2Off,
  },
  {
    id: 'nsfw',
    command: '/nsfw',
    category: 'moderation',
    roleLabel: 'Group Admin',
    acceptsTarget: true,
    defaultArg: 'on',
    route: 'sticker-tools',
    routeLabelEn: 'Sticker & Media Shield',
    routeLabelHi: 'स्टीकर और मीडिया शील्ड',
    descEn: 'Block explicit NSFW media & stickers',
    descHi: 'अश्लील NSFW मीडिया व स्टीकर रोकें',
    icon: ShieldBan,
  },
  {
    id: 'leaderboard',
    command: '/leaderboard',
    category: 'ranking',
    roleLabel: 'Public',
    acceptsTarget: false,
    defaultArg: '',
    route: 'groups',
    routeLabelEn: 'Global Rankings',
    routeLabelHi: 'ग्लोबल रैंकिंग',
    descEn: 'Show global & group leaderboards',
    descHi: 'ग्लोबल व ग्रुप लीडरबोर्ड देखें',
    icon: Trophy,
  },
  {
    id: 'dailytop',
    command: '/dailytop',
    category: 'ranking',
    roleLabel: 'Public',
    acceptsTarget: false,
    defaultArg: '',
    route: 'today',
    routeLabelEn: "Today's Activity",
    routeLabelHi: 'आज की गतिविधि',
    descEn: 'Top active groups & members today',
    descHi: 'आज के टॉप सक्रिय ग्रुप व सदस्य',
    icon: Flame,
  },
  {
    id: 'weeklytop',
    command: '/weeklytop',
    category: 'ranking',
    roleLabel: 'Public',
    acceptsTarget: false,
    defaultArg: '',
    route: 'leaderboard',
    routeLabelEn: 'Weekly Board',
    routeLabelHi: 'साप्ताहिक बोर्ड',
    descEn: 'View top weekly ranking leaders',
    descHi: 'साप्ताहिक रैंकिंग लीडर्स देखें',
    icon: BarChart3,
  },
  {
    id: 'myrank',
    command: '/myrank',
    category: 'ranking',
    roleLabel: 'Public',
    acceptsTarget: false,
    defaultArg: '',
    route: 'profile',
    routeLabelEn: 'My Rank Card',
    routeLabelHi: 'मेरा रैंक कार्ड',
    descEn: 'Check personal rank, XP & streak',
    descHi: 'अपनी रैंक, XP और स्ट्रीक देखें',
    icon: Medal,
  },
  {
    id: 'ranksetup',
    command: '/ranksetup',
    category: 'ranking',
    roleLabel: 'Group Admin',
    acceptsTarget: false,
    defaultArg: '',
    route: 'my-groups',
    routeLabelEn: 'Group Studio',
    routeLabelHi: 'ग्रुप स्टूडियो',
    descEn: 'Configure group ranking, boost & PPM',
    descHi: 'ग्रुप रैंकिंग, बूस्ट और PPM सेट करें',
    icon: SlidersHorizontal,
  },
  {
    id: 'dailydrop',
    command: '/dailydrop',
    category: 'ranking',
    roleLabel: 'Public',
    acceptsTarget: false,
    defaultArg: '',
    route: 'today',
    routeLabelEn: 'Daily Drop',
    routeLabelHi: 'डेली ड्रॉप',
    descEn: 'Open daily movers & snapshot drop',
    descHi: 'आज के मूवर्स व स्नैपशॉट रिपोर्ट',
    icon: Sparkles,
  },
  {
    id: 'aiinsights',
    command: '/aiinsights',
    category: 'ranking',
    roleLabel: 'Public',
    acceptsTarget: false,
    defaultArg: '',
    route: 'ai-recaps',
    routeLabelEn: 'AI Insights',
    routeLabelHi: 'AI इनसाइट्स',
    descEn: 'Generate AI group summary card',
    descHi: 'AI ग्रुप गतिविधि सारांश कार्ड बनाएं',
    icon: Brain,
  },
  {
    id: 'mywrapped',
    command: '/mywrapped',
    category: 'ranking',
    roleLabel: 'Public',
    acceptsTarget: true,
    defaultArg: '',
    route: 'arena-recap',
    routeLabelEn: 'Wrapped 2026',
    routeLabelHi: 'Wrapped 2026',
    descEn: 'Export 1080×1920 Wrapped 2026 story',
    descHi: '1080×1920 Wrapped 2026 कार्ड बनाएं',
    icon: Award,
  },
];

interface QuickCommandToolbarProps {
  currentRoute: RouteKey;
  onNavigate: (route: RouteKey) => void;
}

export const QuickCommandToolbar: React.FC<QuickCommandToolbarProps> = ({
  currentRoute,
  onNavigate,
}) => {
  const { t } = useLanguage();
  const [filter, setFilter] = useState<QuickCommandCategory>('all');
  const [targetArg, setTargetArg] = useState('');
  const [selectedId, setSelectedId] = useState<string>('leaderboard');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(COLLAPSE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(COLLAPSE_STORAGE_KEY, collapsed ? '1' : '0');
    } catch {
      // Ignore storage failure
    }
  }, [collapsed]);

  const visibleCommands = useMemo(() => {
    if (filter === 'all') return QUICK_COMMANDS;
    return QUICK_COMMANDS.filter((item) => item.category === filter);
  }, [filter]);

  const activeCommand = useMemo(() => {
    return (
      visibleCommands.find((item) => item.id === selectedId) ??
      QUICK_COMMANDS.find((item) => item.id === selectedId) ??
      visibleCommands[0] ??
      QUICK_COMMANDS[0]
    );
  }, [visibleCommands, selectedId]);

  const formatCommandString = useCallback(
    (item: QuickCommandItem) => {
      if (!item.acceptsTarget) return item.command;
      const custom = targetArg.trim();
      const arg = custom || item.defaultArg;
      return arg ? `${item.command} ${arg}` : item.command;
    },
    [targetArg]
  );

  const copyCommand = useCallback(
    async (item: QuickCommandItem) => {
      const fullCommand = formatCommandString(item);
      setSelectedId(item.id);
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(fullCommand);
        }
      } catch {
        // Clipboard permission denied; selection still updates preview
      }
      setCopiedId(item.id);
    },
    [formatCommandString]
  );

  useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  const modCount = useMemo(
    () => QUICK_COMMANDS.filter((c) => c.category === 'moderation').length,
    []
  );
  const rankCount = useMemo(
    () => QUICK_COMMANDS.filter((c) => c.category === 'ranking').length,
    []
  );

  const activeCommandText = formatCommandString(activeCommand);
  const isCopied = copiedId === activeCommand.id;

  return (
    <section
      aria-label={t('Quick Moderation & Ranking Command Toolbar', 'त्वरित मॉडरेशन और रैंकिंग कमांड टूलबार')}
      className="glass-panel mb-5 rounded-2xl px-4 py-3"
    >
      {/* Toolbar Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 shrink-0 text-amber-400" />
            <span className="font-display text-xs font-bold tracking-wide text-white uppercase">
              {t('Quick Actions', 'क्विक कमांड्स')}
            </span>
          </div>

          {/* Segmented Category Filter */}
          <div
            role="tablist"
            aria-label={t('Command categories', 'कमांड श्रेणियां')}
            className="inline-flex items-center rounded-xl border border-sky-400/20 bg-[#070d1d] p-0.5"
          >
            {(
              [
                { id: 'all', label: t(`All (${QUICK_COMMANDS.length})`, `सभी (${QUICK_COMMANDS.length})`) },
                { id: 'moderation', label: t(`Moderation (${modCount})`, `मॉडरेशन (${modCount})`) },
                { id: 'ranking', label: t(`Ranking (${rankCount})`, `रैंकिंग (${rankCount})`) },
              ] as const
            ).map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(tab.id)}
                  className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold tabular-nums transition-colors ${
                    active
                      ? tab.id === 'moderation'
                        ? 'bg-sky-500/20 text-sky-200 border border-sky-400/35'
                        : 'bg-amber-500/20 text-amber-200 border border-amber-400/35'
                      : 'border border-transparent text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Target Input + All Commands + Collapse */}
        <div className="flex flex-wrap items-center gap-2">
          {!collapsed && (
            <div className="relative flex items-center">
              <input
                type="text"
                value={targetArg}
                onChange={(e) => setTargetArg(e.target.value)}
                placeholder={t('@user, ID, or arg…', '@यूज़र, ID या तर्क…')}
                aria-label={t('Optional command target or argument', 'वैकल्पिक कमांड टारगेट')}
                className="glass-input w-40 rounded-lg py-1.5 pr-7 pl-2.5 font-mono text-[11px] sm:w-48"
              />
              {targetArg && (
                <button
                  type="button"
                  onClick={() => setTargetArg('')}
                  title={t('Clear argument', 'साफ़ करें')}
                  className="absolute right-1.5 rounded p-0.5 text-slate-400 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          {currentRoute !== 'command-center' && (
            <button
              type="button"
              onClick={() => onNavigate('command-center')}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-sky-400/25 bg-[#0c152d] px-2.5 py-1.5 text-[11px] font-semibold text-sky-200 transition-colors hover:border-amber-400/45 hover:text-amber-300"
            >
              <span>{t('All Commands', 'सभी कमांड्स')}</span>
              <ArrowUpRight className="h-3 w-3" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-expanded={!collapsed}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-semibold text-slate-300 transition-colors hover:border-sky-400/35 hover:text-white"
          >
            {collapsed ? (
              <>
                <ChevronDown className="h-3.5 w-3.5" />
                <span>{t('Expand', 'खोलें')}</span>
              </>
            ) : (
              <>
                <ChevronUp className="h-3.5 w-3.5" />
                <span>{t('Hide', 'छुपाएं')}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="mt-3 space-y-2.5">
          {/* Single-line Command Action Strip */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0">
            {visibleCommands.map((item) => {
              const Icon = item.icon;
              const selected = item.id === activeCommand.id;
              const copied = copiedId === item.id;
              const isMod = item.category === 'moderation';
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void copyCommand(item)}
                  title={`${formatCommandString(item)} — ${t(item.descEn, item.descHi)}`}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 font-mono text-xs font-semibold transition-colors ${
                    selected
                      ? isMod
                        ? 'border-sky-400/60 bg-sky-500/20 text-sky-100'
                        : 'border-amber-400/60 bg-amber-500/20 text-amber-100'
                      : 'border-white/10 bg-[#091229] text-slate-200 hover:border-sky-400/40 hover:bg-[#0e1a3a] hover:text-white'
                  }`}
                >
                  <Icon
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isMod ? 'text-sky-400' : 'text-amber-400'
                    }`}
                  />
                  <span>{item.command}</span>
                  {copied && <Check className="h-3 w-3 text-emerald-400" />}
                </button>
              );
            })}
          </div>

          {/* Active Command Preview & Live Dashboard Execution Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#060c1d]/90 px-3 py-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2.5 text-xs">
              <code className="rounded bg-black/40 px-2 py-0.5 font-mono font-bold text-amber-300">
                {activeCommandText}
              </code>
              <span
                className={`font-mono text-[10px] font-bold uppercase ${
                  activeCommand.category === 'moderation' ? 'text-sky-400' : 'text-amber-300'
                }`}
              >
                {activeCommand.roleLabel}
              </span>
              <span className="truncate text-slate-300">
                {t(activeCommand.descEn, activeCommand.descHi)}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => void copyCommand(activeCommand)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-sky-400/30 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-sky-100 transition-colors hover:bg-sky-500/25"
              >
                {isCopied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span>{t('Copied', 'कॉपी हुआ')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>{t('Copy', 'कॉपी')}</span>
                  </>
                )}
              </button>

              {currentRoute !== activeCommand.route && (
                <button
                  type="button"
                  onClick={() => onNavigate(activeCommand.route)}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-amber-400/35 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 transition-colors hover:bg-amber-500/25"
                >
                  <span>{t(activeCommand.routeLabelEn, activeCommand.routeLabelHi)}</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              )}

              <a
                href={BOT_OPEN_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-white/15 bg-white/[0.05] px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition-colors hover:border-sky-400/40 hover:text-white"
              >
                <span>{t('Bot', 'बॉट')}</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
