import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  Crown,
  ExternalLink,
  Gamepad2,
  Megaphone,
  ShieldCheck,
  Sparkles,
  Trophy,
  Wand2,
} from 'lucide-react';
import { BOT_ADD_TO_GROUP_URL, type RouteKey } from '../components/Layout';
import { apiRequest } from '../lib/api';

interface ProFeaturesPageProps {
  onNavigate: (route: RouteKey) => void;
}

export const ProFeaturesPage: React.FC<ProFeaturesPageProps> = ({ onNavigate }) => {
  const [plans, setPlans] = useState<{
    memberPaidMode: boolean;
    monthlyStars: number;
    monthlyDays: number;
    yearlyStars: number;
    yearlyDays: number;
  } | null>(null);

  const [totalCommands, setTotalCommands] = useState<number | null>(null);

  useEffect(() => {
    apiRequest<{
      memberPaidMode: boolean;
      monthlyStars: number;
      monthlyDays: number;
      yearlyStars: number;
      yearlyDays: number;
    }>('/api/stars/plans')
      .then((res) => setPlans(res))
      .catch(() => null);
    apiRequest<{ totals?: { totalCommands?: number } }>('/api/live/global-stats')
      .then((res) => {
        if (typeof res?.totals?.totalCommands === 'number') {
          setTotalCommands(res.totals.totalCommands);
        }
      })
      .catch(() => null);
  }, []);

  const features = [
    {
      icon: Trophy,
      title: 'Live Group & Member Ranking Engine',
      desc: 'Automated daily, weekly, monthly, and all-time leaderboards with anti-spam validation, rank deltas, and public profiles.',
      route: 'groups' as RouteKey,
    },
    {
      icon: ShieldCheck,
      title: 'Enterprise Group Protection',
      desc: 'Anti-spam filters, anti-flood throttling, anti-link locks, welcome/goodbye greetings, and instant admin audit logs.',
      route: 'security-center' as RouteKey,
    },
    {
      icon: Wand2,
      title: 'PIC WORK AI & Sticker Studio',
      desc: 'Studio color grading, background removal, overlays, and instant 512×512 Telegram WebP sticker exports.',
      route: 'pic-work' as RouteKey,
    },
    {
      icon: Gamepad2,
      title: '50+ Group Games & Economy',
      desc: 'Interactive Telegram games, daily streaks, XP vaults, mystery boxes, bounties, and team competitions.',
      route: 'gaming-center' as RouteKey,
    },
    {
      icon: Megaphone,
      title: 'Rate-Limited Broadcast & Tag All',
      desc: 'Controlled group/channel broadcasts, scheduled campaigns, pinned announcements, and /tagall queues.',
      route: 'broadcast' as RouteKey,
    },
    {
      icon: Bot,
      title: totalCommands
        ? `${totalCommands.toLocaleString()} Verified Commands & Multi-Bot`
        : 'Verified Commands & Multi-Bot',
      desc: 'Paginated interactive Telegram command explorer, clone bot orchestration, and instant command sync.',
      route: 'command-center' as RouteKey,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Hero */}
      <section className="glass-panel rounded-3xl border border-amber-400/30 p-6 sm:p-8">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
          <div className="max-w-2xl space-y-2.5">
            <p className="font-mono text-xs font-bold tracking-wider text-amber-300 uppercase">
              ୨୧ KRISH GROUP ୨୧ · PRO CAPABILITIES
            </p>
            <h1 className="font-display text-2xl font-extrabold text-white sm:text-4xl">
              KRISH GROUP RANKING PRO Suite
            </h1>
            <p className="text-sm leading-relaxed text-slate-300">
              Everything your Telegram community needs in one verified platform: real-time group &amp; user leaderboards, moderation protection, AI recaps, photo editing, and interactive games.
            </p>
          </div>

          <div className="flex flex-wrap gap-3 shrink-0">
            <a
              href={BOT_ADD_TO_GROUP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="glass-btn-primary inline-flex min-h-[44px] items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-extrabold whitespace-nowrap"
            >
              <ExternalLink className="h-4 w-4" />
              ADD KRISH TO YOUR GROUP
            </a>
            <button
              type="button"
              onClick={() => onNavigate('subscriptions')}
              className="glass-btn-secondary inline-flex min-h-[44px] items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold whitespace-nowrap"
            >
              <Crown className="h-4 w-4 text-amber-300" />
              Stars &amp; VIP Plans
            </button>
          </div>
        </div>
      </section>

      {/* Feature Matrix */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {features.map((feat) => {
          const Icon = feat.icon;
          return (
            <button
              key={feat.title}
              type="button"
              onClick={() => onNavigate(feat.route)}
              className="glass-card-3d flex flex-col justify-between rounded-2xl p-5 text-left"
            >
              <div>
                <Icon className="h-5 w-5 text-amber-400" />
                <h2 className="mt-3 font-display text-base font-bold text-white">{feat.title}</h2>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{feat.desc}</p>
              </div>
              <span className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-sky-300">
                Open Module <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </button>
          );
        })}
      </div>

      {/* Live Policy Card */}
      <section className="glass-panel rounded-2xl p-6">
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4.5 w-4.5 text-amber-400" />
              <h2 className="font-display text-lg font-bold text-white">
                Current Access Configuration
              </h2>
            </div>
            <p className="text-xs text-slate-300">
              {plans?.memberPaidMode
                ? `Member VIP mode is enabled via Telegram Stars: ${plans.monthlyStars} Stars (${plans.monthlyDays} days) or ${plans.yearlyStars} Stars (${plans.yearlyDays} days).`
                : 'Core ranking, moderation, search, and community leaderboard features are currently open and active for groups.'}
            </p>
            <div className="flex flex-wrap gap-4 pt-1 text-xs text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                Real PostgreSQL Persistence
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                Firebase Auth &amp; Mirror Sync
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                Official @cchatfightbot Link
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('subscriptions')}
            className="glass-btn-neon-blue inline-flex shrink-0 items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-bold"
          >
            View VIP &amp; Stars Details <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </section>
    </div>
  );
};
