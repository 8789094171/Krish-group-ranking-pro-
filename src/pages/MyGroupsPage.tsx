import React, { useCallback, useEffect, useState } from 'react';
import { Plus, RefreshCw, Settings2, Trophy, Unlink, Users } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type { LeaderboardResponse, UserDashboardResponse } from '../types/api';

interface MyGroupsPageProps {
  onSelectGroup: (groupId: number) => void;
  onOpenConnectGroup: () => void;
  onNavigateAuth: () => void;
}

export const MyGroupsPage: React.FC<MyGroupsPageProps> = ({
  onSelectGroup,
  onOpenConnectGroup,
  onNavigateAuth,
}) => {
  const { user, getIdToken } = useAuth();
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [myGroups, setMyGroups] = useState<UserDashboardResponse['groups']>([]);
  const [allGroups, setAllGroups] = useState<LeaderboardResponse['entries']>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadGroups = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [allRes, mineRes] = await Promise.all([
        apiRequest<LeaderboardResponse>('/api/leaderboard?period=all_time&tier=all'),
        user
          ? getIdToken().then((token) =>
              apiRequest<UserDashboardResponse>('/api/user/dashboard', { token })
            )
          : Promise.resolve(null),
      ]);
      setAllGroups(allRes.entries || []);
      setMyGroups(mineRes?.groups || []);
      if (!user) setScope('all');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Telegram groups.');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    loadGroups();
  }, [loadGroups]);

  const handleVerify = async (groupId: number) => {
    if (!user) return;
    setBusyId(groupId);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/groups/${groupId}/sync`, { method: 'POST', token });
      setNotice('Verified live group metadata and permissions from Telegram.');
      await loadGroups();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Group verification failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnect = async (groupId: number) => {
    if (!user) return;
    setBusyId(groupId);
    setError(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/groups/${groupId}/disconnect`, { method: 'POST', token });
      setNotice('Group disconnected.');
      await loadGroups();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disconnect group.');
    } finally {
      setBusyId(null);
    }
  };

  const items = scope === 'mine' && user ? myGroups : allGroups;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold tracking-wider text-red-600 uppercase">
            Direct Telegram Groups
          </p>
          <h1 className="font-display text-2xl font-bold text-neutral-900">My Groups</h1>
          <p className="text-xs text-neutral-500">
            Manage connected Telegram groups, verify live bot permissions, configure rules/moderation, and track ranking XP.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {user && (
            <div className="flex rounded-lg border border-neutral-200 bg-white p-1">
              <button
                type="button"
                onClick={() => setScope('mine')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                  scope === 'mine' ? 'bg-red-600 text-white' : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                My Groups ({myGroups.length})
              </button>
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                  scope === 'all' ? 'bg-red-600 text-white' : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                All Verified ({allGroups.length})
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onOpenConnectGroup}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Bot to Group
          </button>
        </div>
      </div>

      {!user && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50/70 px-4 py-3 text-xs text-red-900">
          <span>Sign in to connect groups to your account, edit moderation settings, and broadcast to your groups.</span>
          <button
            type="button"
            onClick={onNavigateAuth}
            className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-700"
          >
            Sign In
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          {notice}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[1, 2].map((i) => (
            <div key={i} className="h-44 animate-pulse rounded-xl border border-neutral-200 bg-white" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-neutral-300 bg-white p-10 text-center">
          <Users className="mx-auto h-8 w-8 text-neutral-300" />
          <p className="mt-3 text-sm font-semibold text-neutral-900">No active groups yet</p>
          <p className="mt-1 text-xs text-neutral-500">
            Add the bot directly to your Telegram group — it activates automatically and starts ranking tracking immediately.
          </p>
          <button
            type="button"
            onClick={onOpenConnectGroup}
            className="mt-4 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
          >
            Add Bot to Group
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {items.map((g) => {
            const score = 'allTimeScore' in g ? g.allTimeScore : g.totalScore;
            const rank = 'rank' in g ? g.rank : g.allTimeRank ?? null;
            const isActive = 'isActive' in g ? g.isActive : true;

            return (
              <div
                key={g.id}
                className="flex flex-col justify-between rounded-xl border border-neutral-200 bg-white p-5"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-display text-base font-bold text-neutral-900">
                        {g.title}
                      </p>
                      <p className="mt-0.5 truncate font-mono text-xs text-neutral-500">
                        {g.username ? `@${g.username} · ` : ''}
                        {g.telegramChatId}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 font-mono text-[11px] font-bold uppercase ${
                        isActive ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {isActive ? g.botStatus : 'Disconnected'}
                    </span>
                  </div>

                  <div className="mt-4 grid grid-cols-3 gap-3 border-t border-neutral-100 pt-3 text-xs tabular-nums">
                    <div>
                      <p className="text-[11px] text-neutral-500">Rank</p>
                      <p className="font-bold text-red-600">
                        <Trophy className="mr-1 inline h-3.5 w-3.5" />
                        {rank ? `#${rank}` : '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-neutral-500">Score</p>
                      <p className="font-bold text-neutral-900">{Number(score || 0).toFixed(1)}</p>
                    </div>
                    <div>
                      <p className="text-[11px] text-neutral-500">Members</p>
                      <p className="font-bold text-neutral-900">{g.memberCount.toLocaleString()}</p>
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-neutral-100 pt-3">
                  <button
                    type="button"
                    onClick={() => onSelectGroup(g.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                    Manage & Details
                  </button>
                  {user && (
                    <button
                      type="button"
                      disabled={busyId === g.id}
                      onClick={() => handleVerify(g.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${busyId === g.id ? 'animate-spin' : ''}`} />
                      Verify
                    </button>
                  )}
                  {user && scope === 'mine' && isActive && (
                    <button
                      type="button"
                      disabled={busyId === g.id}
                      onClick={() => handleDisconnect(g.id)}
                      className="ml-auto inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                    >
                      <Unlink className="h-3.5 w-3.5" />
                      Disconnect
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
