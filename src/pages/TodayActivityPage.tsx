import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Award,
  Calendar,
  Clock,
  Flame,
  History,
  RefreshCw,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useLanguage } from '../context/LanguageContext';
import { apiRequest } from '../lib/api';
import type { DailyDropReportPayload, LiveOverviewPayload } from '../types/api';

interface TodayActivityPageProps {
  onSelectGroup: (groupId: number) => void;
  onSelectUser: (telegramUserId: string) => void;
}

export const TodayActivityPage: React.FC<TodayActivityPageProps> = ({
  onSelectGroup,
  onSelectUser,
}) => {
  const { t } = useLanguage();
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [drop, setDrop] = useState<DailyDropReportPayload | null>(null);
  const [overview, setOverview] = useState<LiveOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDailyDrop = useCallback(async (dateOverride?: string, force = false) => {
    setLoading(true);
    setError(null);
    try {
      const targetDate = dateOverride ?? selectedDate;
      const dropUrl = targetDate
        ? `/api/live/daily-drop?date=${encodeURIComponent(targetDate)}`
        : '/api/live/daily-drop';
      const [dropRes, ovRes] = await Promise.all([
        apiRequest<DailyDropReportPayload>(dropUrl),
        apiRequest<LiveOverviewPayload>(force ? '/api/live/overview?refresh=true' : '/api/live/overview'),
      ]);
      setDrop(dropRes);
      setOverview(ovRes);
      if (!selectedDate && dropRes.date) {
        setSelectedDate(dropRes.date);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Daily Drop report.');
    } finally {
      setLoading(false);
    }
  }, [selectedDate]);

  useEffect(() => {
    void loadDailyDrop('', false);
  }, []);

  if (loading && !drop) {
    return <div className="glass-panel h-72 skeleton-shimmer rounded-2xl" />;
  }

  if (error && !drop) {
    return (
      <div className="glass-panel rounded-2xl border border-rose-500/35 p-6 text-xs text-rose-200">
        {error}
      </div>
    );
  }

  const today = overview?.todayActivity;
  const activeDate = drop?.date || today?.scoreDate || '';

  return (
    <div className="space-y-6">
      {/* Header & Historical Date Switcher */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs font-bold tracking-wider text-amber-300 uppercase">
            ୨୧ KRISH GROUP ୨୧ · DAILY DROP · UTC {activeDate}
          </p>
          <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
            {t('Daily Drop & Today Activity', 'डेली ड्रॉप और आज की गतिविधि')}
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">
            {t(
              'Biggest ranking movers, top active groups & members, unlocked achievements, and historical snapshots.',
              'सबसे बड़े रैंक बदलाव, सक्रिय ग्रुप व सदस्य, नए बैज और ऐतिहासिक स्नैपशॉट।'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {drop && drop.availableDates.length > 0 && (
            <div className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#081024] px-3 py-1.5 text-xs text-slate-200">
              <Calendar className="h-3.5 w-3.5 text-amber-300" />
              <select
                value={activeDate}
                onChange={(e) => {
                  const nextDate = e.target.value;
                  setSelectedDate(nextDate);
                  void loadDailyDrop(nextDate, false);
                }}
                className="bg-transparent font-mono text-xs text-white focus:outline-none"
              >
                {drop.availableDates.map((d) => (
                  <option key={d} value={d} className="bg-[#081024] text-white">
                    {d}
                  </option>
                ))}
              </select>
            </div>
          )}
          <button
            type="button"
            onClick={() => void loadDailyDrop(activeDate, true)}
            className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('Refresh', 'रीफ्रेश')}
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4 tabular-nums">
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{t('Messages on Date', 'तारीख पर संदेश')}</span>
            <Flame className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-amber-300">
            {(drop?.summary.totalMessages ?? today?.messagesToday ?? 0).toLocaleString()}
          </p>
          {drop?.summary.deltaVsYesterdayPct !== null && drop?.summary.deltaVsYesterdayPct !== undefined && (
            <p className="mt-1 font-mono text-[11px] text-slate-400">
              {drop.summary.deltaVsYesterdayPct >= 0 ? '+' : ''}
              {drop.summary.deltaVsYesterdayPct}% vs previous day ({drop.summary.yesterdayMessages.toLocaleString()})
            </p>
          )}
        </div>
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{t('Active Groups', 'सक्रिय ग्रुप')}</span>
            <Activity className="h-4 w-4 text-sky-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-sky-300">
            {(drop?.summary.activeGroups ?? today?.activeGroupsToday ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{t('Active Members', 'सक्रिय सदस्य')}</span>
            <Users className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-emerald-300">
            {(drop?.summary.activeMembers ?? today?.activeUsersToday ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{t('Achievements Unlocked', 'नए बैज')}</span>
            <Award className="h-4 w-4 text-purple-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-purple-300">
            {(drop?.summary.achievementsUnlocked ?? 0).toLocaleString()}
          </p>
        </div>
      </div>

      {/* Biggest Ranking Movers & New Achievements */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="glass-panel rounded-2xl p-5">
          <div className="mb-4 flex items-center gap-2">
            <TrendingUp className="h-4.5 w-4.5 text-amber-400" />
            <h2 className="font-display text-base font-bold text-white">
              {t('Biggest Ranking Movers', 'रैंकिंग में सबसे बड़े बदलाव')}
            </h2>
          </div>
          {!drop?.biggestMovers || drop.biggestMovers.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              No ranking movement recorded for {activeDate}.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06] tabular-nums">
              {drop.biggestMovers.slice(0, 8).map((mv) => (
                <button
                  key={mv.groupId}
                  type="button"
                  onClick={() => onSelectGroup(mv.groupId)}
                  className="flex w-full items-center justify-between gap-3 py-3 text-left hover:bg-sky-500/[0.05]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">
                      {mv.currentRank ? `#${mv.currentRank} · ` : ''}
                      {mv.title}
                    </p>
                    <p className="font-mono text-[11px] text-slate-400">
                      {mv.messagesOnDate.toLocaleString()} msgs ({mv.messageDelta >= 0 ? `+${mv.messageDelta}` : mv.messageDelta} vs prev)
                    </p>
                  </div>
                  <div className="shrink-0 font-mono text-xs font-bold">
                    {mv.rankDelta > 0 ? (
                      <span className="inline-flex items-center gap-0.5 text-emerald-400">
                        <ArrowUpRight className="h-3.5 w-3.5" /> ▲{mv.rankDelta}
                      </span>
                    ) : mv.rankDelta < 0 ? (
                      <span className="inline-flex items-center gap-0.5 text-rose-400">
                        <ArrowDownRight className="h-3.5 w-3.5" /> ▼{Math.abs(mv.rankDelta)}
                      </span>
                    ) : (
                      <span className="text-sky-300">
                        {mv.messageDelta >= 0 ? `+${mv.messageDelta}` : mv.messageDelta} msgs
                      </span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="glass-panel rounded-2xl p-5">
          <div className="mb-4 flex items-center gap-2">
            <Award className="h-4.5 w-4.5 text-purple-400" />
            <h2 className="font-display text-base font-bold text-white">
              {t('New Achievements & Badges', 'नई उपलब्धियां और बैज')}
            </h2>
          </div>
          {!drop?.newAchievements || drop.newAchievements.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              No new milestone badges unlocked on {activeDate}.
            </p>
          ) : (
            <div className="space-y-2.5">
              {drop.newAchievements.map((ach) => (
                <div
                  key={ach.id}
                  className="rounded-xl border border-purple-400/20 bg-[#081024] p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-white">{ach.title}</span>
                    <span className="font-mono text-[10px] font-bold uppercase text-amber-300">
                      {ach.badgeTier}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-400">{ach.description}</p>
                  {ach.groupTitle && (
                    <p className="mt-1 font-mono text-[10px] text-sky-300">{ach.groupTitle}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Hourly Activity Chart */}
      <section className="glass-panel rounded-2xl p-5 sm:p-6">
        <h2 className="mb-4 font-display text-base font-bold text-white">
          {t('Hourly Message Velocity (UTC Today)', 'प्रति घंटा संदेश गति (UTC आज)')}
        </h2>
        {!today?.hourlyBreakdown || today.hourlyBreakdown.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-400">
            No accepted message events recorded yet for today ({today?.scoreDate}).
          </p>
        ) : (
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={today.hourlyBreakdown}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148, 163, 184, 0.14)" />
                <XAxis dataKey="hour" stroke="#94a3b8" tick={{ fontSize: 11 }} />
                <YAxis stroke="#94a3b8" tick={{ fontSize: 11 }} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#081024',
                    border: '1px solid rgba(56, 189, 248, 0.3)',
                    borderRadius: '12px',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="messages" name="Messages" fill="#38bdf8" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {/* Most Active Groups & Most Active Members */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="glass-panel rounded-2xl p-5">
          <h2 className="mb-4 font-display text-base font-bold text-white">
            {t('Most Active Groups', 'सबसे सक्रिय ग्रुप')} ({activeDate})
          </h2>
          {!drop?.mostActiveGroups || drop.mostActiveGroups.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-400">No group scores logged yet for {activeDate}.</p>
          ) : (
            <div className="divide-y divide-white/[0.06] tabular-nums">
              {drop.mostActiveGroups.map((g) => (
                <button
                  key={g.groupId}
                  type="button"
                  onClick={() => onSelectGroup(g.groupId)}
                  className="flex w-full items-center justify-between gap-3 py-3 text-left hover:bg-sky-500/[0.05]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">
                      #{g.rank} · {g.title}
                    </p>
                    <p className="font-mono text-[11px] text-slate-400">
                      {g.activeParticipants.toLocaleString()} active participants
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 text-right font-mono">
                    <div>
                      <p className="text-xs font-bold text-amber-300">{g.messages.toLocaleString()} msgs</p>
                      <p className="text-[10px] text-sky-300">{g.score.toFixed(1)} pts</p>
                    </div>
                    <ArrowRight className="h-3.5 w-3.5 text-slate-500" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="glass-panel rounded-2xl p-5">
          <h2 className="mb-4 font-display text-base font-bold text-white">
            {t('Most Active Members', 'सबसे सक्रिय सदस्य')} ({activeDate})
          </h2>
          {!drop?.mostActiveMembers || drop.mostActiveMembers.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-400">
              No member activity logged yet for {activeDate}.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06] tabular-nums">
              {drop.mostActiveMembers.map((u) => (
                <button
                  key={`${u.telegramUserId}-${u.rank}`}
                  type="button"
                  onClick={() => onSelectUser(u.telegramUserId)}
                  className="flex w-full items-center justify-between gap-3 py-3 text-left hover:bg-sky-500/[0.05]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">
                      #{u.rank} · {u.displayName}
                    </p>
                    <p className="truncate font-mono text-[11px] text-slate-400">
                      {u.username ? `@${u.username}` : `ID ${u.telegramUserId}`}
                      {u.groupTitle ? ` · ${u.groupTitle}` : ''}
                    </p>
                  </div>
                  <div className="shrink-0 text-right font-mono">
                    <p className="text-xs font-bold text-amber-300">{u.messages.toLocaleString()} msgs</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Dated Historical Snapshots */}
      <section className="glass-panel rounded-2xl p-5">
        <div className="mb-3 flex items-center gap-2">
          <History className="h-4.5 w-4.5 text-amber-400" />
          <h2 className="font-display text-base font-bold text-white">
            {t('Persisted Daily Drop Snapshots', 'ऐतिहासिक डेली ड्रॉप स्नैपशॉट')}
          </h2>
        </div>
        {!drop?.snapshots || drop.snapshots.length === 0 ? (
          <p className="text-xs text-slate-400">No historical snapshots stored yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-sky-400/20 text-[11px] text-slate-400 uppercase">
                  <th className="py-2.5 pr-3">Date</th>
                  <th className="px-3 py-2.5">Scope</th>
                  <th className="px-3 py-2.5 text-right">Messages</th>
                  <th className="px-3 py-2.5 text-right">Members</th>
                  <th className="py-2.5 pl-3 text-right">Top Contributor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] tabular-nums">
                {drop.snapshots.map((sn, i) => (
                  <tr
                    key={`${sn.snapshotDate}-${sn.scopeKey}-${i}`}
                    onClick={() => {
                      setSelectedDate(sn.snapshotDate);
                      void loadDailyDrop(sn.snapshotDate, false);
                    }}
                    className="cursor-pointer hover:bg-sky-500/[0.05]"
                  >
                    <td className="py-2.5 pr-3 font-mono font-semibold text-white">{sn.snapshotDate}</td>
                    <td className="px-3 py-2.5 font-mono text-sky-300">{sn.scopeKey}</td>
                    <td className="px-3 py-2.5 text-right font-mono font-bold text-amber-300">
                      {sn.totalMessages.toLocaleString()}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-slate-200">
                      {sn.activeMembers.toLocaleString()}
                    </td>
                    <td className="py-2.5 pl-3 text-right text-slate-300">
                      {sn.topMemberName ? `${sn.topMemberName} (${sn.topMemberCount})` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Recent Verified Events Stream */}
      {today?.recentEvents && today.recentEvents.length > 0 && (
        <section className="glass-panel rounded-2xl p-5">
          <div className="mb-3 flex items-center gap-2">
            <Clock className="h-4.5 w-4.5 text-sky-400" />
            <h2 className="font-display text-base font-bold text-white">
              {t('Recent Verified Activity Stream', 'हालिया सत्यापित गतिविधि फ़ीड')}
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-sky-400/20 text-[11px] text-slate-400 uppercase">
                  <th className="py-2.5 pr-3">Group</th>
                  <th className="px-3 py-2.5">Event</th>
                  <th className="px-3 py-2.5 text-right">Points</th>
                  <th className="py-2.5 pl-3 text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] tabular-nums">
                {today.recentEvents.map((ev) => (
                  <tr
                    key={ev.id}
                    onClick={() => onSelectGroup(ev.groupId)}
                    className="cursor-pointer hover:bg-sky-500/[0.05]"
                  >
                    <td className="py-2.5 pr-3 font-semibold text-white">{ev.groupTitle}</td>
                    <td className="px-3 py-2.5 font-mono text-sky-300">{ev.eventType}</td>
                    <td className="px-3 py-2.5 text-right font-mono font-bold text-amber-300">
                      +{ev.pointsAwarded.toFixed(2)}
                    </td>
                    <td className="py-2.5 pl-3 text-right font-mono text-slate-400">
                      {new Date(ev.eventTimestamp).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
