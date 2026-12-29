import React, { useCallback, useEffect, useState } from 'react';
import {
  Award,
  Bell,
  CheckCheck,
  Download,
  LogIn,
  LogOut,
  Settings,
  Trophy,
  User as UserIcon,
} from 'lucide-react';
import type { RouteKey } from '../components/Layout';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type { UserDashboardResponse } from '../types/api';

interface ProfilePageProps {
  onNavigate: (route: RouteKey) => void;
  onSelectGroup: (groupId: number) => void;
}

export const ProfilePage: React.FC<ProfilePageProps> = ({ onNavigate, onSelectGroup }) => {
  const { user, profile, signOut, getIdToken } = useAuth();
  const [data, setData] = useState<UserDashboardResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadProfileData = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<UserDashboardResponse>('/api/user/dashboard', { token });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load profile details.');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    if (user) loadProfileData();
  }, [user, loadProfileData]);

  const markRead = async (id: number) => {
    const token = await getIdToken();
    await apiRequest(`/api/notifications/${id}/read`, { method: 'POST', token });
    await loadProfileData();
  };

  const markAllRead = async () => {
    const token = await getIdToken();
    await apiRequest('/api/notifications/read-all', { method: 'POST', token });
    await loadProfileData();
  };

  if (!user || !profile) {
    return (
      <div className="mx-auto max-w-md rounded-2xl border border-neutral-200 bg-white p-8 text-center">
        <UserIcon className="mx-auto h-10 w-10 text-red-600" />
        <h1 className="mt-3 font-display text-lg font-bold text-neutral-900">Sign In Required</h1>
        <p className="mt-1 text-xs text-neutral-500">
          Sign in to view your profile, achievement badges, ranking points, and notification center.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('login')}
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
        >
          <LogIn className="h-3.5 w-3.5" />
          Sign In
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Profile Header */}
      <section className="rounded-2xl border border-neutral-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-4">
            <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-red-600 font-display text-xl font-bold text-white">
              {profile.displayName.slice(0, 1).toUpperCase()}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-display text-xl font-bold text-neutral-900">
                  {profile.displayName}
                </h1>
                <span className="font-mono text-[11px] font-bold text-red-600 uppercase">
                  {profile.role}
                </span>
              </div>
              <p className="text-xs text-neutral-500">{profile.email}</p>
              <p className="mt-0.5 font-mono text-[11px] text-neutral-500">
                {profile.telegramHandle ? `Telegram: ${profile.telegramHandle}` : 'No Telegram handle linked'}
                {profile.telegramUserId ? ` · ID: ${profile.telegramUserId}` : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {profile.telegramUserId && (
              <>
                <a
                  href={`/api/live/users/${encodeURIComponent(profile.telegramUserId)}/card.png`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
                >
                  <Download className="h-3.5 w-3.5 text-red-600" />
                  Profile Card PNG
                </a>
                <a
                  href={`/api/live/wrapped-2026/card.png?mode=user&telegramUserId=${encodeURIComponent(profile.telegramUserId)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  <Download className="h-3.5 w-3.5 text-amber-700" />
                  Wrapped 2026 PNG
                </a>
              </>
            )}
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
            >
              <Settings className="h-3.5 w-3.5" />
              Account Settings
            </button>
            <button
              type="button"
              onClick={() => signOut()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}

      {/* My Ranking, Points & XP */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <p className="text-xs font-semibold text-neutral-500">Best Global Rank</p>
          <p className="mt-1 font-display text-2xl font-bold text-red-600 tabular-nums">
            {data?.summary.bestRank ? `#${data.summary.bestRank}` : '—'}
          </p>
          <p className="mt-1 text-[11px] text-neutral-500 uppercase">
            Trophy: {data?.summary.trophyTier || 'contender'}
          </p>
        </div>
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <p className="text-xs font-semibold text-neutral-500">My Points</p>
          <p className="mt-1 font-display text-2xl font-bold text-neutral-900 tabular-nums">
            {(data?.summary.totalPoints ?? 0).toFixed(1)}
          </p>
          <p className="mt-1 text-[11px] text-neutral-500 tabular-nums">
            {(data?.summary.totalXp ?? 0).toLocaleString()} Total XP
          </p>
        </div>
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <p className="text-xs font-semibold text-neutral-500">Verified Reach</p>
          <p className="mt-1 font-display text-2xl font-bold text-neutral-900 tabular-nums">
            {(data?.summary.totalMembers ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 text-[11px] text-neutral-500 tabular-nums">
            {data?.summary.myGroupsCount ?? 0} groups · {data?.summary.myChannelsCount ?? 0} channels
          </p>
        </div>
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <p className="text-xs font-semibold text-neutral-500">Achievements</p>
          <p className="mt-1 font-display text-2xl font-bold text-neutral-900 tabular-nums">
            {data?.summary.achievementsCount ?? 0}
          </p>
          <p className="mt-1 text-[11px] text-neutral-500">Verified milestone badges</p>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Achievements Gallery */}
        <section className="rounded-xl border border-neutral-200 bg-white p-6">
          <div className="mb-4 flex items-center gap-2">
            <Award className="h-4.5 w-4.5 text-red-600" />
            <h2 className="font-display text-base font-bold text-neutral-900">
              My Achievement Badges
            </h2>
          </div>
          {loading && !data ? (
            <p className="text-xs text-neutral-500">Loading achievements…</p>
          ) : !data || data.achievements.length === 0 ? (
            <p className="text-xs text-neutral-500">
              No achievement badges unlocked yet. Connect and grow verified Telegram groups to unlock milestone badges automatically.
            </p>
          ) : (
            <div className="space-y-2.5">
              {data.achievements.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => onSelectGroup(a.groupId)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border border-neutral-200 p-3.5 text-left hover:border-red-300"
                >
                  <div>
                    <p className="text-xs font-bold text-neutral-900">{a.title}</p>
                    <p className="text-[11px] text-neutral-600">{a.description}</p>
                    {a.groupTitle && (
                      <p className="mt-1 font-mono text-[10px] text-neutral-400">{a.groupTitle}</p>
                    )}
                  </div>
                  <div className="shrink-0 text-right">
                    <Trophy className="ml-auto h-4 w-4 text-red-600" />
                    <span className="font-mono text-[10px] font-bold text-red-600 uppercase">
                      {a.tier}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Notification Center */}
        <section className="rounded-xl border border-neutral-200 bg-white p-6">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Bell className="h-4.5 w-4.5 text-red-600" />
              <h2 className="font-display text-base font-bold text-neutral-900">
                Notification Center
                {data && data.notifications.unreadCount > 0 && (
                  <span className="ml-2 font-mono text-xs text-red-600">
                    ({data.notifications.unreadCount} unread)
                  </span>
                )}
              </h2>
            </div>
            {data && data.notifications.unreadCount > 0 && (
              <button
                type="button"
                onClick={markAllRead}
                className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 hover:underline"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                Mark all read
              </button>
            )}
          </div>

          {(() => {
            const notifList =
              data?.notifications.items ?? data?.notifications.notifications ?? [];
            if (notifList.length === 0) {
              return (
                <p className="text-xs text-neutral-500">
                  No notifications yet. Broadcast completions, connections, and report updates appear here automatically.
                </p>
              );
            }
            return (
              <div className="space-y-2.5">
                {notifList.map((n) => (
                <div
                  key={n.id}
                  className={`rounded-lg border p-3.5 text-xs ${
                    n.isRead ? 'border-neutral-200 bg-white' : 'border-red-200 bg-red-50/40'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-neutral-900">{n.title}</p>
                      <p className="mt-0.5 text-neutral-600">{n.message}</p>
                      <p className="mt-1 font-mono text-[10px] text-neutral-400">
                        {new Date(n.createdAt).toLocaleString()}
                      </p>
                    </div>
                    {!n.isRead && (
                      <button
                        type="button"
                        onClick={() => markRead(n.id)}
                        className="shrink-0 text-[11px] font-semibold text-red-600 hover:underline"
                      >
                        Mark read
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            );
          })()}
        </section>
      </div>
    </div>
  );
};
