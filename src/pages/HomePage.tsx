import React, { useState } from 'react';
import {
  Activity,
  ArrowRight,
  Flame,
  Gamepad2,
  Megaphone,
  MessageSquare,
  Music,
  Radio,
  Settings,
  Shield,
  ShieldCheck,
  Smartphone,
  TrendingUp,
  Trophy,
  UserCheck,
  Users,
  Wand2,
} from 'lucide-react';
import heroBannerImg from '../assets/images/hero_royal_ecosystem_1796667194209.jpg';
import picWorkBannerImg from '../assets/images/picwork_studio_banner_1796667194643.jpg';
import { AddToGroupCard } from '../components/AddToGroupCard';
import { IntegrationBanner } from '../components/IntegrationBanner';
import type { RouteKey } from '../components/Layout';
import type { DashboardPayload, LeaderboardEntry } from '../types/api';

interface HomePageProps {
  data: DashboardPayload | null;
  loading: boolean;
  error: string | null;
  refreshingIntegration: boolean;
  onRefreshDashboard: (forceIntegration?: boolean) => void;
  onSelectGroup: (groupId: number) => void;
  onNavigate: (route: RouteKey) => void;
  onOpenConnect: (mode: 'group' | 'channel') => void;
}

function formatTrophy(tier?: string): string {
  switch (tier) {
    case 'champion':
      return 'Champion';
    case 'diamond':
      return 'Diamond';
    case 'gold':
      return 'Gold';
    case 'silver':
      return 'Silver';
    case 'bronze':
      return 'Bronze';
    default:
      return 'Contender';
  }
}

export const HomePage: React.FC<HomePageProps> = ({
  data,
  loading,
  error,
  refreshingIntegration,
  onRefreshDashboard,
  onSelectGroup,
  onNavigate,
  onOpenConnect,
}) => {
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [picBannerFailed, setPicBannerFailed] = useState(false);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="glass-panel h-40 animate-pulse rounded-2xl" />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="glass-panel h-28 animate-pulse rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="glass-panel rounded-2xl border border-rose-400/35 p-6 text-sm text-rose-100">
        <p className="font-semibold">Unable to load live platform data</p>
        <p className="mt-1 text-xs text-rose-200/80">{error}</p>
        <button
          type="button"
          onClick={() => onRefreshDashboard(false)}
          className="glass-btn-primary mt-3 rounded-xl px-4 py-2 text-xs font-semibold"
        >
          Retry
        </button>
      </div>
    );
  }

  const kpis = data?.kpis;
  const top3 = data?.top3 || [];
  const risingGroups = data?.risingGroups || [];
  const mostActiveGroups = data?.mostActiveGroups || [];

  return (
    <div className="space-y-6">
      <IntegrationBanner
        integration={data?.integration ?? null}
        maintenanceMode={data?.maintenanceMode}
        refreshing={refreshingIntegration}
        onRefresh={() => onRefreshDashboard(true)}
        onOpenSetup={() => onNavigate('help')}
      />

      {/* Premium Royal Obsidian + Gold + Purple Hero */}
      <section className="relative overflow-hidden rounded-3xl border border-amber-400/25 bg-[#08080f] min-h-[260px] flex items-end">
        {!heroImgFailed ? (
          <img
            src={heroBannerImg}
            alt="KRISH GROUP RANKING PRO Command Ecosystem"
            referrerPolicy="no-referrer"
            onError={() => setHeroImgFailed(true)}
            className="absolute inset-0 h-full w-full object-cover opacity-50"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-purple-950/70 via-[#08080f] to-amber-950/40" />
        )}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-[#060609] via-[#060609]/82 to-[#060609]/35"
        />

        <div className="relative z-10 flex w-full flex-col justify-between gap-6 p-6 sm:p-8 lg:flex-row lg:items-end">
          <div className="max-w-2xl space-y-2.5">
            <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-300 uppercase">
              KRISH GROUP RANKING PRO · ROYAL EDITION
            </p>
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-white sm:text-4xl">
              Telegram Ranking, PIC WORK BOT &amp; Android Command Ecosystem
            </h1>
            <p className="text-sm leading-relaxed text-zinc-300">
              Real-time group leaderboards, AI photo &amp; sticker editing, voice music queues, moderation locks, and multi-bot clone orchestration verified against Telegram and PostgreSQL.
            </p>
          </div>

          <div className="flex flex-wrap gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="glass-btn-primary inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-xl px-5 py-2.5 text-xs font-bold"
            >
              <Activity className="h-4 w-4" />
              Open Dashboard
            </button>
            <button
              type="button"
              onClick={() => onNavigate('message-control')}
              className="glass-btn-secondary inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2.5 text-xs font-semibold"
            >
              <MessageSquare className="h-4 w-4 text-purple-300" />
              Message Control
            </button>
            <button
              type="button"
              onClick={() => onNavigate('pic-work')}
              className="glass-btn-secondary inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2.5 text-xs font-semibold"
            >
              <Wand2 className="h-4 w-4 text-amber-300" />
              PIC WORK BOT
            </button>
            <button
              type="button"
              onClick={() => onNavigate('android-app')}
              className="glass-btn-secondary inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2.5 text-xs font-semibold"
            >
              <Smartphone className="h-4 w-4 text-sky-300" />
              Android App
            </button>
          </div>
        </div>
      </section>

      {/* Scoped Premium Add-to-Group Invitation Card */}
      <AddToGroupCard compact onOpenGrowthCenter={() => onNavigate('growth-center')} />

      {/* 4 Primary 3D Glass KPI Cards */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Verified Groups</span>
            <Users className="h-4 w-4 text-cyan-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {(kpis?.registeredGroups ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {(kpis?.totalGroupMembers ?? 0).toLocaleString()} verified group members
          </p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Verified Channels</span>
            <Radio className="h-4 w-4 text-blue-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {(kpis?.registeredChannels ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {(kpis?.totalChannelSubscribers ?? 0).toLocaleString()} channel subscribers
          </p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Verified Activity</span>
            <Activity className="h-4 w-4 text-violet-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {(kpis?.totalVerifiedEventsAllTime ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {(kpis?.todayMessages ?? 0).toLocaleString()} today ·{' '}
            {(kpis?.todaySpamBlocked ?? 0).toLocaleString()} spam blocked
          </p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Broadcast Deliveries</span>
            <Megaphone className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {(kpis?.totalBroadcastsSent ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {(kpis?.totalBroadcastJobs ?? 0).toLocaleString()} logged broadcast jobs
          </p>
        </div>
      </section>

      {/* Global Top 3 Trophy Podium */}
      <section className="glass-panel rounded-2xl p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-bold text-white">
              Global Top 3 Trophy Podium
            </h2>
            <p className="text-xs text-slate-400">
              Ranked strictly by server-calculated verified Telegram score, active participation, and member growth.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('leaderboard')}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
          >
            Full Leaderboard <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {top3.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/15 p-8 text-center">
            <p className="text-sm font-semibold text-white">No active groups yet</p>
            <p className="mt-1 text-xs text-slate-400">
              Add @cchatfightbot to any Telegram group to automatically activate ranking tracking and appear on the live leaderboard.
            </p>
            <button
              type="button"
              onClick={() => onOpenConnect('group')}
              className="glass-btn-primary mt-4 rounded-xl px-4 py-2 text-xs font-semibold"
            >
              Add Bot to Group
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {top3.map((g: LeaderboardEntry, idx: number) => (
              <button
                key={g.id}
                type="button"
                onClick={() => onSelectGroup(g.id)}
                className={`glass-card-3d group flex flex-col justify-between rounded-2xl p-5 text-left ${
                  idx === 0 ? 'border-amber-400/55' : ''
                }`}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span
                      className={`inline-flex items-center gap-1.5 font-mono text-xs font-bold ${
                        idx === 0 ? 'text-amber-300' : 'text-amber-200/80'
                      }`}
                    >
                      <Trophy className={`h-4 w-4 ${idx === 0 ? 'text-amber-400' : 'text-amber-300/75'}`} />
                      #{g.rank} · {formatTrophy(g.trophyTier)}
                    </span>
                    <span className="font-mono text-xs font-semibold text-slate-400 tabular-nums">
                      Lv.{g.level ?? 1}
                    </span>
                  </div>

                  <p className="mt-3 truncate font-display text-base font-bold text-white group-hover:text-cyan-200">
                    {g.title}
                  </p>
                  <p className="mt-0.5 truncate font-mono text-xs text-slate-400">
                    {g.username ? `@${g.username}` : g.telegramChatId}
                    {g.countryCode ? ` · ${g.countryCode}` : ''}
                  </p>
                </div>

                <div className="mt-4 flex items-end justify-between border-t border-white/10 pt-3">
                  <div>
                    <p className="text-[11px] font-medium text-slate-400">Verified Score</p>
                    <p className="font-display text-xl font-bold text-white tabular-nums">
                      {g.totalScore.toFixed(1)}
                    </p>
                  </div>
                  <div className="text-right text-xs text-slate-300 tabular-nums">
                    <p className="font-semibold text-white">
                      {g.memberCount.toLocaleString()} members
                    </p>
                    <p className="font-mono text-[11px] text-cyan-300">
                      {(g.xp ?? 0).toLocaleString()} XP
                    </p>
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Rising Groups & Most Active Groups */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="glass-panel rounded-2xl p-6">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-4.5 w-4.5 text-cyan-400" />
              <h2 className="font-display text-base font-bold text-white">Rising Groups</h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('leaderboard')}
              className="text-xs font-semibold text-cyan-300 hover:underline"
            >
              Explore Rankings
            </button>
          </div>

          {risingGroups.length === 0 ? (
            <p className="text-xs text-slate-400">No verified groups available yet.</p>
          ) : (
            <div className="divide-y divide-white/8">
              {risingGroups.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => onSelectGroup(g.id)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-3 text-left transition hover:bg-white/[0.04]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">{g.title}</p>
                    <p className="text-xs text-slate-400 tabular-nums">
                      Rank #{g.rank} · {g.memberCount.toLocaleString()} members
                      {g.countryCode ? ` · ${g.countryCode}` : ''}
                    </p>
                  </div>
                  <div className="shrink-0 text-right tabular-nums">
                    <p className="font-mono text-xs font-bold text-emerald-400">
                      {(g.netGrowth ?? 0) >= 0 ? `+${g.netGrowth ?? 0}` : g.netGrowth} growth
                    </p>
                    <p className="font-mono text-[11px] text-slate-400">
                      {g.totalScore.toFixed(1)} pts
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="glass-panel rounded-2xl p-6">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Flame className="h-4.5 w-4.5 text-violet-400" />
              <h2 className="font-display text-base font-bold text-white">Most Active Groups</h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('analytics')}
              className="text-xs font-semibold text-cyan-300 hover:underline"
            >
              View Analytics
            </button>
          </div>

          {mostActiveGroups.length === 0 ? (
            <p className="text-xs text-slate-400">No verified activity recorded yet.</p>
          ) : (
            <div className="divide-y divide-white/8">
              {mostActiveGroups.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => onSelectGroup(g.id)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-3 text-left transition hover:bg-white/[0.04]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">{g.title}</p>
                    <p className="font-mono text-xs text-slate-400 tabular-nums">
                      Lv.{g.level ?? 1} · {(g.xp ?? 0).toLocaleString()} XP
                    </p>
                  </div>
                  <div className="shrink-0 text-right tabular-nums">
                    <p className="font-mono text-xs font-bold text-cyan-300">
                      {(g.totalVerifiedEvents ?? 0).toLocaleString()} events
                    </p>
                    <p className="font-mono text-[11px] text-slate-400">
                      {g.totalScore.toFixed(1)} pts
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* PIC WORK BOT Studio Spotlight */}
      <section className="relative overflow-hidden rounded-3xl border border-purple-400/30 bg-[#0b0a14]">
        <div className="grid grid-cols-1 lg:grid-cols-12 items-center">
          <div className="lg:col-span-7 p-6 sm:p-8 space-y-3">
            <p className="font-mono text-[11px] font-bold tracking-[0.18em] text-purple-300 uppercase">
              INTEGRATED IN TELEGRAM &amp; ANDROID · SHARP + GEMINI VISION
            </p>
            <h2 className="font-display text-xl sm:text-2xl font-extrabold text-white">
              PIC WORK BOT — 9 AI &amp; Studio Image Tools
            </h2>
            <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
              Remove backgrounds cleanly, apply Royal Gold &amp; Neon Purple studio grades, crop &amp; resize, render headline text overlays, convert formats, or generate 512×512 Telegram WebP stickers from any photo.
            </p>
            <div className="flex flex-wrap gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => onNavigate('pic-work')}
                className="glass-btn-primary inline-flex min-h-[44px] items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap"
              >
                <Wand2 className="h-4 w-4" />
                Open PIC WORK Studio
              </button>
              <button
                type="button"
                onClick={() => onNavigate('android-app')}
                className="glass-btn-secondary inline-flex min-h-[44px] items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold whitespace-nowrap"
              >
                <Smartphone className="h-4 w-4 text-amber-300" />
                Android Companion App
              </button>
            </div>
          </div>
          <div className="lg:col-span-5 h-48 lg:h-full min-h-[200px] relative overflow-hidden">
            {!picBannerFailed ? (
              <img
                src={picWorkBannerImg}
                alt="PIC WORK BOT Crystal Studio"
                referrerPolicy="no-referrer"
                onError={() => setPicBannerFailed(true)}
                className="h-full w-full object-cover opacity-85"
              />
            ) : (
              <div className="h-full w-full bg-gradient-to-br from-purple-900/60 to-amber-900/40" />
            )}
            <div className="absolute inset-0 bg-gradient-to-r from-[#0b0a14] via-transparent to-transparent hidden lg:block" />
          </div>
        </div>
      </section>

      {/* 12-Module Ecosystem Launchers */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-bold text-white">
              12-Module Platform Hub
            </h2>
            <p className="text-xs text-zinc-400">
              Unified architecture across Web Dashboard, 136+ Telegram Commands, and Kotlin Android App.
            </p>
          </div>
          <span className="font-mono text-xs text-amber-300 tabular-nums">
            {data?.activeRuleCount ?? 0} live security rules
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              route: 'dashboard' as RouteKey,
              icon: Trophy,
              accent: 'text-amber-400',
              cardClass: 'neon-card-gold',
              title: '1. Ranking Engine',
              desc: 'Daily, weekly, monthly & all-time scores with automatic updates.',
            },
            {
              route: 'leaderboard' as RouteKey,
              icon: TrendingUp,
              accent: 'text-sky-400',
              cardClass: 'neon-card-blue',
              title: '2. Leaderboard',
              desc: 'Global podium, country filters, and live member rank tables.',
            },
            {
              route: 'my-groups' as RouteKey,
              icon: Users,
              accent: 'text-emerald-400',
              cardClass: 'glass-card-3d',
              title: '3. Group Management',
              desc: 'Verified chats, score controls, rules & broadcast dispatch.',
            },
            {
              route: 'pic-work' as RouteKey,
              icon: Wand2,
              accent: 'text-purple-400',
              cardClass: 'neon-card-purple',
              title: '4. PIC WORK BOT',
              desc: 'AI photo editing, remove BG, filters, text overlay & WebP stickers.',
            },
            {
              route: 'message-control' as RouteKey,
              icon: MessageSquare,
              accent: 'text-purple-300',
              cardClass: 'neon-card-purple',
              title: '5. Message Control',
              desc: 'Message editor, delete & auto-delete, search, keywords & logs.',
            },
            {
              route: 'security-center' as RouteKey,
              icon: ShieldCheck,
              accent: 'text-sky-300',
              cardClass: 'glass-card-3d',
              title: '6. Auto Moderation',
              desc: 'Anti-spam, anti-link, anti-flood, slowmode & admin shields.',
            },
            {
              route: 'command-center' as RouteKey,
              icon: Shield,
              accent: 'text-amber-300',
              cardClass: 'glass-card-3d',
              title: '7. Tag & Commands',
              desc: 'Rate-limited /tagall, /tagadmins & 136+ Telegram bot commands.',
            },
            {
              route: 'gaming-center' as RouteKey,
              icon: Gamepad2,
              accent: 'text-amber-300',
              cardClass: 'glass-card-3d',
              title: '8. Games & Arena',
              desc: '/mines, /quiz, /trivia, /wordgame, /rps & XP missions.',
            },
            {
              route: 'music' as RouteKey,
              icon: Music,
              accent: 'text-sky-300',
              cardClass: 'glass-card-3d',
              title: '9. Music & Voice',
              desc: 'Voice chat audio queue, MP4 video center & HTML5 players.',
            },
            {
              route: 'profile' as RouteKey,
              icon: UserCheck,
              accent: 'text-amber-300',
              cardClass: 'glass-card-3d',
              title: '10. User Profile',
              desc: 'Firebase account linking, Telegram ID binding & notifications.',
            },
            {
              route: 'settings' as RouteKey,
              icon: Settings,
              accent: 'text-zinc-300',
              cardClass: 'glass-card-3d',
              title: '11. Settings & Health',
              desc: 'Bot permissions, clone sync, maintenance & DB health.',
            },
            {
              route: 'android-app' as RouteKey,
              icon: Smartphone,
              accent: 'text-sky-400',
              cardClass: 'neon-card-blue',
              title: '12. Android App Hub',
              desc: '12-module Kotlin Compose mobile client & live REST API verification.',
            },
          ].map((card) => {
            const Icon = card.icon;
            return (
              <button
                key={card.title}
                type="button"
                onClick={() => onNavigate(card.route)}
                className={`${card.cardClass} rounded-2xl p-5 text-left transition-transform hover:-translate-y-0.5`}
              >
                <Icon className={`h-5 w-5 ${card.accent}`} />
                <h3 className="mt-3 font-display text-sm font-bold text-white">{card.title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-zinc-400">{card.desc}</p>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
};
