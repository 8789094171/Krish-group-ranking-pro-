import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  Download,
  Flame,
  Gamepad2,
  Gift,
  History,
  ShieldCheck,
  Trophy,
  Users,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { LiveUserDetailPayload } from '../types/api';

interface UserDetailPageProps {
  telegramUserId: string;
  onBack: () => void;
  onSelectGroup: (groupId: number) => void;
}

export const UserDetailPage: React.FC<UserDetailPageProps> = ({
  telegramUserId,
  onBack,
  onSelectGroup,
}) => {
  const [data, setData] = useState<LiveUserDetailPayload | null>(null);
  const [history, setHistory] = useState<{
    dailyTimeline: Array<{ date: string; messages: number }>;
    groupBreakdown: Array<{ groupId: number; groupTitle: string; messagesCount: number; rankingPoints: number }>;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, histRes] = await Promise.all([
        apiRequest<LiveUserDetailPayload>(`/api/live/users/${encodeURIComponent(telegramUserId)}`),
        apiRequest<{
          ok: boolean;
          dailyTimeline: Array<{ date: string; messages: number }>;
          groupBreakdown: Array<{ groupId: number; groupTitle: string; messagesCount: number; rankingPoints: number }>;
        }>(`/api/live/users/${encodeURIComponent(telegramUserId)}/history`).catch(() => null),
      ]);
      setData(res);
      if (histRes) setHistory(histRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load member profile.');
    } finally {
      setLoading(false);
    }
  }, [telegramUserId]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const getInitials = (name: string) => {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return name.slice(0, 2).toUpperCase();
  };

  if (loading && !data) {
    return <div className="glass-panel h-72 skeleton-shimmer rounded-2xl" />;
  }

  if (error || !data) {
    return (
      <div className="glass-panel rounded-2xl border border-rose-500/35 p-6 text-xs text-rose-200">
        <p className="font-semibold">{error || 'Telegram user profile not found.'}</p>
        <button
          type="button"
          onClick={onBack}
          className="glass-btn-secondary mt-3 inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to User Leaderboard
        </button>
      </div>
    );
  }

  const { profile, activity, groups, achievements, gifts } = data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300 hover:text-amber-300"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to User Leaderboard
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={`/api/live/users/${encodeURIComponent(profile.telegramUserId)}/card.png`}
            target="_blank"
            rel="noreferrer"
            className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
          >
            <Download className="h-3.5 w-3.5 text-sky-400" />
            Profile Card PNG
          </a>
          <a
            href={`/api/live/wrapped-2026/card.png?mode=user&telegramUserId=${encodeURIComponent(profile.telegramUserId)}`}
            target="_blank"
            rel="noreferrer"
            className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold"
          >
            <Download className="h-3.5 w-3.5" />
            Wrapped 2026 (1080×1920)
          </a>
          <div className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-400">
            <ShieldCheck className="h-4 w-4 text-sky-400" />
            Verified Profile
          </div>
        </div>
      </div>

      {/* Member Profile Header */}
      <section className="glass-panel rounded-2xl p-6">
        <div className="flex flex-col justify-between gap-5 lg:flex-row lg:items-center">
          <div className="flex items-center gap-4 min-w-0">
            <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl border border-amber-400/45 bg-gradient-to-br from-amber-500/25 via-sky-600/20 to-[#081024] font-display text-xl font-bold text-amber-300">
              {getInitials(profile.displayName)}
            </div>
            <div className="min-w-0">
              <p className="font-mono text-[11px] font-bold tracking-wider text-amber-300 uppercase">
                Global Rank #{profile.globalRank} · {profile.percentileLabel}
              </p>
              <h1 className="truncate font-display text-2xl font-bold text-white">
                {profile.displayName}
              </h1>
              <p className="mt-0.5 font-mono text-xs text-slate-400">
                {profile.username ? `@${profile.username} · ` : ''}
                Telegram ID: {profile.telegramUserId}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4 border-t border-white/10 pt-4 lg:border-t-0 lg:pt-0 tabular-nums">
            <div>
              <p className="text-[11px] font-medium text-slate-400">Ranking Score</p>
              <p className="font-display text-2xl font-bold text-amber-300">
                {profile.rankingScore.toLocaleString()}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-slate-400">Level</p>
              <p className="font-display text-2xl font-bold text-sky-300">Lv.{profile.level}</p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-slate-400">Total XP</p>
              <p className="font-display text-2xl font-bold text-white">
                {profile.xp.toLocaleString()}
              </p>
            </div>
          </div>
        </div>

        {/* XP Level Progress Bar */}
        <div className="mt-5 border-t border-white/10 pt-4">
          <div className="flex items-center justify-between text-xs tabular-nums">
            <span className="font-semibold text-white">
              Level {profile.level} Progress ({profile.trophyTier.toUpperCase()} Tier)
            </span>
            <span className="font-mono text-slate-400">
              {profile.xp.toLocaleString()} / {profile.nextLevelXp.toLocaleString()} XP (
              {profile.levelProgressPct}%)
            </span>
          </div>
          <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-[#091228]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-sky-400 via-blue-500 to-amber-400 transition-all"
              style={{ width: `${Math.max(4, profile.levelProgressPct)}%` }}
            />
          </div>
        </div>
      </section>

      {/* Activity Statistics Grid */}
      <section className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6 tabular-nums">
        {[
          { label: 'Messages Today', value: activity.todayMessages, accent: 'text-amber-300' },
          { label: 'Messages (Week)', value: activity.weeklyMessages, accent: 'text-sky-300' },
          { label: 'Messages (Month)', value: activity.monthlyMessages, accent: 'text-white' },
          { label: 'Total Messages', value: activity.totalMessages, accent: 'text-emerald-300' },
          {
            label: 'Games Won / Played',
            value: `${activity.gamesWon} / ${activity.gamesPlayed}`,
            accent: 'text-sky-300',
          },
          {
            label: 'Current / Best Streak',
            value: `${profile.streakDays}d / ${profile.bestStreak}d`,
            accent: 'text-amber-300',
          },
        ].map((stat) => (
          <div key={stat.label} className="glass-card-3d rounded-2xl p-4">
            <p className="text-[11px] font-medium text-slate-400">{stat.label}</p>
            <p className={`mt-1 font-display text-xl font-bold ${stat.accent}`}>
              {typeof stat.value === 'number' ? stat.value.toLocaleString() : stat.value}
            </p>
          </div>
        ))}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Verified Group Memberships */}
        <section className="glass-panel rounded-2xl p-5 sm:p-6 lg:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="h-4.5 w-4.5 text-sky-400" />
              <h2 className="font-display text-base font-bold text-white">
                Active Group Memberships ({groups.length})
              </h2>
            </div>
            <span className="font-mono text-[11px] text-slate-400">
              {profile.lastActiveAt
                ? `Last seen ${new Date(profile.lastActiveAt).toLocaleDateString()}`
                : 'Active member'}
            </span>
          </div>

          {groups.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              No active group memberships recorded yet.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06] tabular-nums">
              {groups.map((g) => (
                <button
                  key={g.groupId}
                  type="button"
                  onClick={() => onSelectGroup(g.groupId)}
                  className="flex w-full items-center justify-between gap-3 py-3 text-left transition-colors hover:bg-sky-500/[0.05]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white hover:text-sky-300">
                      {g.groupTitle}
                    </p>
                    <p className="font-mono text-[11px] text-slate-400">
                      {g.groupUsername ? `@${g.groupUsername} · ` : ''}
                      {g.groupRank ? `Group Rank #${g.groupRank} · ` : ''}
                      {g.memberCount.toLocaleString()} members
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 text-right">
                    <div>
                      <p className="font-mono text-xs font-bold text-sky-300">
                        {g.messagesInGroup.toLocaleString()} msgs
                      </p>
                      <p className="font-mono text-[10px] text-amber-300">
                        {g.rankingPointsInGroup.toLocaleString()} pts
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 text-slate-500" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Achievements & Collectible Gifts */}
        <section className="glass-panel space-y-5 rounded-2xl p-5 sm:p-6 lg:col-span-5">
          <div>
            <div className="mb-3 flex items-center gap-2">
              <Award className="h-4.5 w-4.5 text-amber-400" />
              <h2 className="font-display text-base font-bold text-white">
                Achievements ({achievements.length})
              </h2>
            </div>

            {achievements.length === 0 ? (
              <div className="rounded-xl border border-dashed border-sky-400/20 p-4 text-xs text-slate-400">
                No milestone achievements unlocked yet. Keep chatting and winning games in verified groups!
              </div>
            ) : (
              <div className="space-y-2.5">
                {achievements.map((ach, idx) => (
                  <div
                    key={`${ach.title}-${idx}`}
                    className="rounded-xl border border-amber-400/25 bg-[#091228] p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold text-white">
                        <Trophy className="h-3.5 w-3.5 text-amber-400" />
                        {ach.title}
                      </span>
                      <span className="font-mono text-[10px] font-bold text-sky-300 uppercase">
                        {ach.tier}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400">{ach.description}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {gifts.length > 0 && (
            <div className="border-t border-white/10 pt-4">
              <div className="mb-3 flex items-center gap-2">
                <Gift className="h-4 w-4 text-sky-400" />
                <h3 className="font-display text-sm font-bold text-white">
                  Earned Gifts ({gifts.length})
                </h3>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {gifts.map((gift) => (
                  <div
                    key={gift.key}
                    className="rounded-xl border border-sky-400/20 bg-[#081024] p-2.5 text-xs"
                  >
                    <p className="font-semibold text-white">
                      {gift.emoji} {gift.name}
                    </p>
                    <p className="font-mono text-[10px] text-slate-400 tabular-nums">
                      x{gift.quantity} · {gift.source}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="border-t border-white/10 pt-4 flex items-center justify-between text-xs text-slate-400 tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <Flame className="h-3.5 w-3.5 text-amber-400" />
              Rep: <strong className="text-white">{profile.repPoints}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Gamepad2 className="h-3.5 w-3.5 text-sky-400" />
              Game Pts: <strong className="text-white">{activity.gamePoints}</strong>
            </span>
          </div>
        </section>
      </div>

      {/* Ranking & Message Activity History */}
      {history && history.dailyTimeline.length > 0 && (
        <section className="glass-panel rounded-2xl p-5 sm:p-6">
          <div className="mb-3 flex items-center gap-2">
            <History className="h-4.5 w-4.5 text-amber-400" />
            <h2 className="font-display text-base font-bold text-white">
              Recent Daily Participation Timeline
            </h2>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7 tabular-nums">
            {history.dailyTimeline.map((pt) => (
              <div key={pt.date} className="rounded-xl border border-white/10 bg-[#081024] p-3 text-center">
                <p className="font-mono text-[10px] text-slate-400">{pt.date}</p>
                <p className="mt-1 font-display text-lg font-bold text-amber-300">
                  {pt.messages.toLocaleString()}
                </p>
                <p className="text-[10px] text-slate-500">msgs</p>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
