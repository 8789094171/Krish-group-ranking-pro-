import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Award,
  Calendar,
  Clock,
  ExternalLink,
  Filter,
  Flame,
  MessageSquare,
  Search,
  Shield,
  Trophy,
  User as UserIcon,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../lib/api';

interface MemberItem {
  id: number;
  groupId: number;
  groupTitle: string | null;
  telegramUserId: string;
  username: string | null;
  firstName: string;
  lastName: string | null;
  isAdmin: boolean;
  status: string;
  totalMessages: number;
  periodMessages: number;
  periodXp: number;
  totalXp: number;
  level: number;
  rank: number;
  lastSeenAt: string | null;
}

interface MemberProfilePayload {
  member: MemberItem & {
    todayMessages: number;
    weeklyMessages: number;
    monthlyMessages: number;
    todayXp: number;
  };
  groups: Array<{
    groupId: number;
    groupTitle: string | null;
    status: string;
    messageCount: number;
  }>;
}

export const MemberRankingsPage: React.FC = () => {
  const [period, setPeriod] = useState<'today' | 'weekly' | 'monthly' | 'all_time'>('all_time');
  const [groupId, setGroupId] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [sort, setSort] = useState<'messages' | 'xp' | 'name'>('messages');

  const [members, setMembers] = useState<MemberItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Selected Member Profile Modal
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [profileData, setProfileData] = useState<MemberProfilePayload | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);

  const loadMembers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        period,
        sort,
      });
      if (groupId) params.set('groupId', groupId);
      if (search.trim()) params.set('search', search.trim());

      const res = await apiRequest<{ members: MemberItem[] }>(`/api/members/rankings?${params.toString()}`);
      setMembers(res.members || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load member rankings.');
    } finally {
      setLoading(false);
    }
  }, [period, groupId, search, sort]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadMembers();
    }, 200);
    return () => clearTimeout(timer);
  }, [loadMembers]);

  const openProfile = async (telegramUserId: string, gId: number) => {
    setSelectedUserId(telegramUserId);
    setSelectedGroupId(gId);
    setProfileLoading(true);
    try {
      const res = await apiRequest<MemberProfilePayload>(
        `/api/members/profile?telegramUserId=${encodeURIComponent(telegramUserId)}&groupId=${gId}`
      );
      setProfileData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load member profile.');
    } finally {
      setProfileLoading(false);
    }
  };

  const getInitials = (name: string) => {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return name.slice(0, 2).toUpperCase();
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold tracking-wider text-cyan-400 uppercase">
            Verified Member Activity &amp; Live Ranking
          </p>
          <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
            Member Ranking &amp; Engagement Center
          </h1>
          <p className="text-xs text-slate-400">
            Real-time Telegram member message tracking, XP, levels, and period rankings.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 font-mono text-xs font-semibold text-emerald-400">
            <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
            Live Sync Active
          </span>
        </div>
      </div>

      {/* Period Tabs */}
      <div className="flex flex-wrap gap-2 rounded-2xl border border-white/10 bg-white/[0.03] p-1.5 backdrop-blur-md">
        {[
          { key: 'today', label: "Today's Ranking", icon: Flame },
          { key: 'weekly', label: 'Weekly Ranking', icon: Calendar },
          { key: 'monthly', label: 'Monthly Ranking', icon: Award },
          { key: 'all_time', label: 'All-Time Ranking', icon: Trophy },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = period === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setPeriod(tab.key as any)}
              className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold transition-all ${
                active
                  ? 'bg-gradient-to-r from-red-600 to-rose-600 text-white shadow-lg shadow-red-600/30'
                  : 'text-slate-400 hover:bg-white/5 hover:text-white'
              }`}
            >
              <Icon className={`h-4 w-4 ${active ? 'text-white' : 'text-slate-400'}`} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Filters Bar */}
      <div className="grid grid-cols-1 gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-md md:grid-cols-3">
        <div className="relative md:col-span-1">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search member name or @username…"
            className="w-full rounded-xl border border-white/10 bg-black/40 py-2.5 pr-4 pl-10 text-xs text-white placeholder:text-slate-500 focus:border-red-500 focus:outline-none"
          />
        </div>

        <select
          value={groupId}
          onChange={(e) => setGroupId(e.target.value)}
          className="rounded-xl border border-white/10 bg-black/40 px-3.5 py-2.5 text-xs font-medium text-slate-200 focus:border-red-500 focus:outline-none"
        >
          <option value="">All Verified Groups</option>
          {Array.from(new Set(members.map((m) => m.groupId))).map((gId) => {
            const found = members.find((m) => m.groupId === gId);
            return (
              <option key={gId} value={gId}>
                {found?.groupTitle || `Group #${gId}`}
              </option>
            );
          })}
        </select>

        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as any)}
          className="rounded-xl border border-white/10 bg-black/40 px-3.5 py-2.5 text-xs font-medium text-slate-200 focus:border-red-500 focus:outline-none"
        >
          <option value="messages">Sort by Message Count</option>
          <option value="xp">Sort by Total XP</option>
          <option value="name">Sort by Member Name</option>
        </select>
      </div>

      {/* Members Grid / List */}
      {loading ? (
        <div className="flex h-64 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.02]">
          <div className="flex items-center gap-3 text-slate-400">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-red-500 border-t-transparent" />
            <span className="text-xs font-semibold">Loading verified member rankings…</span>
          </div>
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-6 text-center text-xs text-rose-300">
          {error}
        </div>
      ) : members.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-12 text-center">
          <Users className="mx-auto h-10 w-10 text-slate-500" />
          <p className="mt-3 text-sm font-semibold text-white">No active members found</p>
          <p className="mt-1 text-xs text-slate-400">
            Active Telegram member messages and activity will appear here automatically as members chat.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {members.map((m) => {
            const isTop3 = m.rank <= 3;
            return (
              <button
                key={`${m.groupId}-${m.telegramUserId}`}
                type="button"
                onClick={() => openProfile(m.telegramUserId, m.groupId)}
                className={`group relative flex flex-col justify-between rounded-2xl border p-5 text-left transition-all hover:scale-[1.01] ${
                  isTop3
                    ? 'border-red-500/40 bg-gradient-to-br from-red-950/20 via-black/40 to-neutral-900/40 shadow-xl shadow-red-500/10'
                    : 'border-white/10 bg-white/[0.03] hover:border-white/20 hover:bg-white/[0.05]'
                }`}
              >
                <div>
                  {/* Top Row: Rank & Badges */}
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1 font-mono text-xs font-bold ${
                        m.rank === 1
                          ? 'bg-amber-400 text-black shadow-md shadow-amber-400/30'
                          : m.rank === 2
                            ? 'bg-slate-300 text-black shadow-md shadow-slate-300/30'
                            : m.rank === 3
                              ? 'bg-amber-700 text-white shadow-md shadow-amber-700/30'
                              : 'bg-white/10 text-slate-300'
                      }`}
                    >
                      <Trophy className="h-3.5 w-3.5" />
                      #{m.rank}
                    </span>
                    <span className="font-mono text-xs font-semibold text-cyan-400">
                      Level {m.level}
                    </span>
                  </div>

                  {/* Member Identity */}
                  <div className="mt-4 flex items-center gap-3.5">
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-red-600 to-rose-700 text-sm font-bold text-white shadow-md shadow-red-600/30">
                      {getInitials(m.firstName)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-sm font-bold text-white group-hover:text-red-400">
                          {m.firstName} {m.lastName || ''}
                        </p>
                        {m.isAdmin && (
                          <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[9px] font-bold text-rose-300 uppercase">
                            Admin
                          </span>
                        )}
                      </div>
                      <p className="truncate text-xs text-slate-400">
                        {m.username ? `@${m.username}` : `ID: ${m.telegramUserId}`}
                      </p>
                    </div>
                  </div>

                  {/* Group Tag */}
                  <p className="mt-3 truncate text-[11px] font-medium text-slate-400">
                    Group: <span className="text-slate-200">{m.groupTitle || `Group #${m.groupId}`}</span>
                  </p>
                </div>

                {/* Stats Breakdown */}
                <div className="mt-5 grid grid-cols-2 gap-2 border-t border-white/10 pt-4">
                  <div className="rounded-xl bg-black/30 p-2.5">
                    <p className="text-[10px] font-semibold text-slate-400 uppercase">
                      {period.replace('_', ' ')} Messages
                    </p>
                    <p className="mt-0.5 font-mono text-sm font-bold text-white tabular-nums">
                      {m.periodMessages.toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-xl bg-black/30 p-2.5">
                    <p className="text-[10px] font-semibold text-slate-400 uppercase">XP Earned</p>
                    <p className="mt-0.5 font-mono text-sm font-bold text-cyan-400 tabular-nums">
                      +{m.periodXp.toLocaleString()} XP
                    </p>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Member Activity Profile Modal */}
      {selectedUserId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/85 backdrop-blur-md"
            onClick={() => setSelectedUserId(null)}
          />
          <div className="relative z-10 w-full max-w-xl rounded-3xl border border-white/20 bg-neutral-950 p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/10 pb-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-600 text-white font-bold">
                  {profileData?.member ? getInitials(profileData.member.firstName) : 'MA'}
                </div>
                <div>
                  <h2 className="font-display text-base font-bold text-white">
                    Member Activity Profile
                  </h2>
                  <p className="text-xs text-slate-400">Verified Telegram engagement telemetry</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedUserId(null)}
                className="rounded-xl border border-white/10 bg-white/5 p-2 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {profileLoading ? (
              <div className="flex h-64 items-center justify-center">
                <div className="flex items-center gap-3 text-slate-400">
                  <div className="h-5 w-5 animate-spin rounded-full border-2 border-red-500 border-t-transparent" />
                  <span className="text-xs font-semibold">Loading member telemetry…</span>
                </div>
              </div>
            ) : profileData?.member ? (
              <div className="mt-5 space-y-5">
                {/* Identity Summary Card */}
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-lg font-bold text-white">
                        {profileData.member.firstName} {profileData.member.lastName || ''}
                      </p>
                      <p className="text-xs text-cyan-400">
                        {profileData.member.username ? `@${profileData.member.username}` : `Telegram ID: ${profileData.member.telegramUserId}`}
                      </p>
                    </div>
                    <span className="rounded-xl bg-red-600/20 border border-red-500/30 px-3 py-1 font-mono text-xs font-bold text-red-400">
                      Level {profileData.member.level}
                    </span>
                  </div>
                </div>

                {/* 4 Period Metrics Grid */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl border border-white/10 bg-black/40 p-3">
                    <p className="text-[10px] font-semibold text-slate-400 uppercase">Today Messages</p>
                    <p className="mt-1 font-mono text-lg font-bold text-white tabular-nums">
                      {profileData.member.todayMessages.toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-black/40 p-3">
                    <p className="text-[10px] font-semibold text-slate-400 uppercase">Weekly Messages</p>
                    <p className="mt-1 font-mono text-lg font-bold text-white tabular-nums">
                      {profileData.member.weeklyMessages.toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-black/40 p-3">
                    <p className="text-[10px] font-semibold text-slate-400 uppercase">Monthly Messages</p>
                    <p className="mt-1 font-mono text-lg font-bold text-white tabular-nums">
                      {profileData.member.monthlyMessages.toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-black/40 p-3">
                    <p className="text-[10px] font-semibold text-slate-400 uppercase">Total Messages</p>
                    <p className="mt-1 font-mono text-lg font-bold text-emerald-400 tabular-nums">
                      {profileData.member.totalMessages.toLocaleString()}
                    </p>
                  </div>
                </div>

                {/* XP & Last Active */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl border border-white/10 bg-black/40 p-3.5">
                    <p className="text-xs text-slate-400">Total XP Earned</p>
                    <p className="mt-1 font-mono text-xl font-bold text-cyan-400 tabular-nums">
                      +{profileData.member.totalXp.toLocaleString()} XP
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-black/40 p-3.5">
                    <p className="text-xs text-slate-400">Last Active Time</p>
                    <p className="mt-1 font-mono text-xs font-semibold text-slate-200">
                      {profileData.member.lastSeenAt ? new Date(profileData.member.lastSeenAt).toLocaleString() : 'Recently'}
                    </p>
                  </div>
                </div>

                {/* Groups Roster */}
                <div>
                  <p className="mb-2 text-xs font-semibold text-slate-400 uppercase">
                    Verified Group Memberships ({profileData.groups.length})
                  </p>
                  <div className="space-y-2">
                    {profileData.groups.map((g) => (
                      <div key={g.groupId} className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.02] px-3.5 py-2.5">
                        <span className="text-xs font-medium text-white">{g.groupTitle || `Group #${g.groupId}`}</span>
                        <span className="font-mono text-xs font-semibold text-cyan-400">{g.messageCount} messages</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <p className="py-8 text-center text-xs text-slate-400">Profile data unavailable.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
