import React, { useCallback, useEffect, useState } from 'react';
import {
  Crown,
  MessageSquare,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  UserMinus,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface MemberRow {
  id: number;
  groupId: number;
  groupTitle: string;
  telegramUserId: string;
  username: string | null;
  fullName: string;
  isBot: boolean;
  isAdmin: boolean;
  status: string;
  optedOut: boolean;
  messageCount: number;
  xp: number;
  level: number;
  lastSeenAt: string;
}

interface MembersOverviewResponse {
  summary: {
    totalGroupMembersReported: number;
    trackedRecords: number;
    uniqueTrackedUsers: number;
    adminRecords: number;
    optedOutCount: number;
    telegramDmUsers: number;
    dmEligibleUsers: number;
    blockedUsers: number;
    webProfilesCount: number;
  };
  groups: Array<{ id: number; title: string; memberCount: number }>;
  members: MemberRow[];
  webProfiles: Array<{
    id: number;
    displayName: string;
    email: string | null;
    telegramHandle: string | null;
    role: string;
    createdAt: string;
  }>;
}

interface MembersPageProps {
  onSelectGroup: (groupId: number) => void;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toISOString().replace('T', ' ').slice(0, 16);
}

export const MembersPage: React.FC<MembersPageProps> = ({ onSelectGroup }) => {
  const { user, getIdToken } = useAuth();
  const [data, setData] = useState<MembersOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [groupId, setGroupId] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'active' | 'admins' | 'opted_out'>('all');
  const [activeView, setActiveView] = useState<'telegram' | 'profiles'>('telegram');

  const loadMembers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = user ? await getIdToken() : null;
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (groupId) params.set('groupId', groupId);
      if (roleFilter !== 'all') params.set('filter', roleFilter);
      params.set('limit', '150');

      const res = await apiRequest<MembersOverviewResponse>(
        `/api/members/overview?${params.toString()}`,
        { token }
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load member directory.');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken, search, groupId, roleFilter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadMembers();
    }, 180);
    return () => clearTimeout(timer);
  }, [loadMembers]);

  const summary = data?.summary;

  return (
    <div className="space-y-6">
      {/* Header Glass Panel */}
      <section className="glass-panel rounded-2xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] font-bold tracking-wider text-cyan-300 uppercase">
              VERIFIED TELEGRAM MEMBER DIRECTORY
            </p>
            <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-white">
              Members &amp; Community Profiles
            </h1>
            <p className="mt-1 text-xs text-slate-400">
              Real-time member activity, XP levels, admin roles, DM broadcast eligibility, and tag opt-out status synced from PostgreSQL.
            </p>
          </div>
          <button
            type="button"
            onClick={loadMembers}
            disabled={loading}
            className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Directory
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-xl border border-rose-400/35 bg-rose-500/12 px-4 py-3 text-xs text-rose-200">
            {error}
          </div>
        )}
      </section>

      {/* 4 Real KPI Glass Cards */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Total Group Members</span>
            <Users className="h-4 w-4 text-cyan-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {(summary?.totalGroupMembersReported ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {(summary?.uniqueTrackedUsers ?? 0).toLocaleString()} unique observed members
          </p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Group Admins</span>
            <Crown className="h-4 w-4 text-violet-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {(summary?.adminRecords ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            Verified creators &amp; administrators
          </p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>DM Broadcast Eligible</span>
            <MessageSquare className="h-4 w-4 text-blue-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {(summary?.dmEligibleUsers ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {(summary?.telegramDmUsers ?? 0).toLocaleString()} total bot users ·{' '}
            {summary?.blockedUsers ?? 0} blocked
          </p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Tag Opt-Outs &amp; Accounts</span>
            <UserMinus className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {(summary?.optedOutCount ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
            {(summary?.webProfilesCount ?? 0).toLocaleString()} web platform accounts
          </p>
        </div>
      </section>

      {/* Main Directory Table Panel */}
      <section className="glass-panel overflow-hidden rounded-2xl">
        {/* Tabs + Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setActiveView('telegram')}
              className={`border-b-2 pb-1 text-xs font-semibold transition ${
                activeView === 'telegram'
                  ? 'border-cyan-400 text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              Telegram Members ({data?.members.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setActiveView('profiles')}
              className={`border-b-2 pb-1 text-xs font-semibold transition ${
                activeView === 'profiles'
                  ? 'border-cyan-400 text-white'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              Platform Accounts ({data?.webProfiles.length ?? 0})
            </button>
          </div>

          {activeView === 'telegram' && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name, @username, ID…"
                  className="glass-input w-52 rounded-xl py-1.5 pr-3 pl-8 text-xs"
                />
              </div>

              <select
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="glass-input rounded-xl px-3 py-1.5 text-xs"
              >
                <option value="">All Verified Groups</option>
                {(data?.groups ?? []).map((g) => (
                  <option key={g.id} value={String(g.id)}>
                    {g.title} ({g.memberCount})
                  </option>
                ))}
              </select>

              <select
                value={roleFilter}
                onChange={(e) =>
                  setRoleFilter(e.target.value as 'all' | 'active' | 'admins' | 'opted_out')
                }
                className="glass-input rounded-xl px-3 py-1.5 text-xs"
              >
                <option value="all">All Roles</option>
                <option value="active">Active Messagers</option>
                <option value="admins">Admins Only</option>
                <option value="opted_out">Tag Opted-Out</option>
              </select>
            </div>
          )}
        </div>

        {loading && !data ? (
          <div className="space-y-3 p-6">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="h-11 animate-pulse rounded-xl bg-white/[0.04]" />
            ))}
          </div>
        ) : activeView === 'telegram' ? (
          !data || data.members.length === 0 ? (
            <div className="p-10 text-center">
              <UserCheck className="mx-auto h-8 w-8 text-cyan-400/70" />
              <p className="mt-3 text-sm font-semibold text-white">No tracked members matched</p>
              <p className="mt-1 text-xs text-slate-400">
                Members are automatically indexed in PostgreSQL as they send verified messages or join groups connected to @cchatfightbot.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 font-mono text-[11px] text-slate-400 uppercase">
                    <th className="px-5 py-3">Member</th>
                    <th className="px-4 py-3">Group</th>
                    <th className="px-4 py-3">Role / Status</th>
                    <th className="px-4 py-3 text-right">Messages</th>
                    <th className="px-4 py-3 text-right">XP &amp; Level</th>
                    <th className="px-5 py-3 text-right">Last Seen (UTC)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/8">
                  {data.members.map((m) => (
                    <tr key={m.id} className="transition hover:bg-white/[0.04]">
                      <td className="px-5 py-3">
                        <p className="font-semibold text-white">{m.fullName}</p>
                        <p className="font-mono text-[11px] text-slate-400">
                          {m.username ? `@${m.username}` : `ID ${m.telegramUserId}`}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => onSelectGroup(m.groupId)}
                          className="font-medium text-cyan-300 hover:text-cyan-200 hover:underline"
                        >
                          {m.groupTitle}
                        </button>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px]">
                        <span
                          className={
                            m.isAdmin || m.status === 'creator'
                              ? 'font-semibold text-violet-300'
                              : m.optedOut
                                ? 'text-amber-300'
                                : 'text-slate-300'
                          }
                        >
                          {m.isAdmin ? 'ADMIN' : m.status.toUpperCase()}
                        </span>
                        {m.optedOut && (
                          <span className="ml-2 text-amber-300">· OPTED OUT</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-white tabular-nums">
                        {m.messageCount.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        <span className="font-semibold text-cyan-300">
                          {m.xp.toLocaleString()} XP
                        </span>
                        <span className="ml-1.5 text-slate-400">Lv.{m.level}</span>
                      </td>
                      <td className="px-5 py-3 text-right font-mono text-[11px] text-slate-400 tabular-nums">
                        {formatDateTime(m.lastSeenAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 font-mono text-[11px] text-slate-400 uppercase">
                  <th className="px-5 py-3">User</th>
                  <th className="px-4 py-3">Email</th>
                  <th className="px-4 py-3">Telegram Handle</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-5 py-3 text-right">Joined (UTC)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/8">
                {(data?.webProfiles ?? []).map((p) => (
                  <tr key={p.id} className="transition hover:bg-white/[0.04]">
                    <td className="px-5 py-3 font-semibold text-white">{p.displayName}</td>
                    <td className="px-4 py-3 font-mono text-slate-300">{p.email || '—'}</td>
                    <td className="px-4 py-3 font-mono text-cyan-300">
                      {p.telegramHandle ? `@${p.telegramHandle.replace(/^@/, '')}` : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center gap-1 font-mono text-[11px] font-semibold uppercase ${
                          p.role === 'admin' ? 'text-violet-300' : 'text-slate-300'
                        }`}
                      >
                        {p.role === 'admin' && <ShieldCheck className="h-3.5 w-3.5" />}
                        {p.role}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-[11px] text-slate-400 tabular-nums">
                      {formatDateTime(p.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
