import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  RefreshCw,
  Sparkles,
  Swords,
  Trophy,
  Users,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { apiRequest } from '../lib/api';
import type { LiveGroupEntry, VerifiedAiInsightsPayload } from '../types/api';

interface AiActivityRecapsPageProps {
  onSelectGroup: (groupId: number) => void;
  onSelectUser: (telegramUserId: string) => void;
}

export const AiActivityRecapsPage: React.FC<AiActivityRecapsPageProps> = ({
  onSelectGroup,
  onSelectUser,
}) => {
  const { lang, t } = useLanguage();
  const [data, setData] = useState<VerifiedAiInsightsPayload | null>(null);
  const [groups, setGroups] = useState<LiveGroupEntry[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [telegramUserIdInput, setTelegramUserIdInput] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadInsights = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (selectedGroupId) qs.set('groupId', selectedGroupId);
      if (telegramUserIdInput.trim()) qs.set('telegramUserId', telegramUserIdInput.trim());
      qs.set('lang', lang);

      const [insightsRes, groupsRes] = await Promise.all([
        apiRequest<VerifiedAiInsightsPayload>(`/api/live/ai-insights?${qs.toString()}`),
        groups.length === 0
          ? apiRequest<{ ok: boolean; entries: LiveGroupEntry[] }>('/api/live/groups?pageSize=25')
          : Promise.resolve({ ok: true, entries: groups }),
      ]);
      setData(insightsRes);
      if (groups.length === 0 && groupsRes.entries) {
        setGroups(groupsRes.entries);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load AI Insights.');
    } finally {
      setLoading(false);
    }
  }, [selectedGroupId, telegramUserIdInput, lang, groups.length]);

  useEffect(() => {
    void loadInsights();
  }, [selectedGroupId, lang]);

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    try {
      const res = await apiRequest<VerifiedAiInsightsPayload>('/api/live/ai-insights', {
        method: 'POST',
        body: {
          groupId: selectedGroupId ? Number(selectedGroupId) : null,
          telegramUserId: telegramUserIdInput.trim() || null,
          lang,
        },
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate AI insights.');
    } finally {
      setGenerating(false);
    }
  };

  if (loading && !data) {
    return <div className="glass-panel h-72 skeleton-shimmer rounded-2xl" />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs font-bold tracking-wider text-sky-300 uppercase">
            ୨୧ KRISH GROUP ୨୧ · AI INSIGHTS ENGINE
          </p>
          <h1 className="font-display text-2xl font-bold text-white sm:text-3xl">
            {t('Verified AI Insights & Analytics', 'सत्यापित AI इनसाइट्स और विश्लेषण')}
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">
            {t(
              'Grounded strictly in live PostgreSQL records: daily vs weekly velocity, momentum shifts, and #1 comparisons.',
              'केवल लाइव डेटाबेस आंकड़ों पर आधारित: दैनिक बनाम साप्ताहिक गति, ट्रेंड और #1 से तुलना।'
            )}
          </p>
        </div>

        <button
          type="button"
          disabled={generating}
          onClick={handleGenerate}
          className="glass-btn-primary inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold disabled:opacity-60"
        >
          {generating ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          {generating ? t('Synthesizing…', 'विश्लेषण जारी…') : t('Generate Fresh AI Insights', 'ताज़ा AI विश्लेषण बनाएँ')}
        </button>
      </div>

      {/* Filters Bar */}
      <section className="glass-panel flex flex-wrap items-end gap-3 rounded-2xl p-4">
        <div className="min-w-[200px] flex-1">
          <label className="mb-1 block text-[11px] font-semibold text-slate-400">
            {t('Analyze Specific Group (Optional)', 'ग्रुप चुनें (वैकल्पिक)')}
          </label>
          <select
            value={selectedGroupId}
            onChange={(e) => setSelectedGroupId(e.target.value)}
            className="glass-input w-full rounded-xl px-3 py-2 text-xs text-white"
          >
            <option value="" className="bg-[#081024]">
              All Network Groups (Global View)
            </option>
            {groups.map((g) => (
              <option key={g.id} value={String(g.id)} className="bg-[#081024]">
                #{g.rank} · {g.title}
              </option>
            ))}
          </select>
        </div>

        <div className="min-w-[200px] flex-1">
          <label className="mb-1 block text-[11px] font-semibold text-slate-400">
            {t('Head-to-Head Telegram User ID (Optional)', 'Telegram यूज़र ID तुलना (वैकल्पिक)')}
          </label>
          <input
            type="text"
            value={telegramUserIdInput}
            onChange={(e) => setTelegramUserIdInput(e.target.value)}
            placeholder="e.g. 123456789"
            className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
          />
        </div>

        <button
          type="button"
          onClick={() => void loadInsights()}
          className="glass-btn-secondary rounded-xl px-4 py-2 text-xs font-semibold"
        >
          {t('Apply Filters', 'लागू करें')}
        </button>
      </section>

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-200">
          {error}
        </div>
      )}

      {data && (
        <>
          {/* Narrative + Structured Insights */}
          <section className="glass-panel rounded-2xl border border-amber-400/30 p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
              <span className="font-bold text-amber-300">
                {data.source === 'gemini' && data.model
                  ? `GEMINI INSIGHTS · ${data.model} · ${data.language.toUpperCase()}`
                  : `VERIFIED DB ANALYTICS · ${data.language.toUpperCase()}`}
              </span>
              <span className="text-slate-400 tabular-nums">
                AI Quota Today: {data.quota.usedToday}/{data.quota.dailyLimit} · Updated{' '}
                {new Date(data.generatedAt).toLocaleTimeString()}
              </span>
            </div>

            <p className="text-base leading-relaxed text-white">{data.narrative}</p>

            {data.insights.length > 0 && (
              <div className="grid grid-cols-1 gap-2 border-t border-white/10 pt-4 sm:grid-cols-2">
                {data.insights.map((line, i) => (
                  <div key={i} className="flex items-start gap-2 rounded-xl bg-white/[0.03] p-3 text-xs text-slate-200">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                    <span>{line}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Daily vs Weekly Performance Velocity */}
            <div className="grid grid-cols-2 gap-3 border-t border-white/10 pt-4 sm:grid-cols-4 tabular-nums">
              <div>
                <p className="text-[11px] text-slate-400">{t('Active Groups', 'सक्रिय ग्रुप')}</p>
                <p className="font-display text-xl font-bold text-sky-300">
                  {data.networkPerformance.activeGroups.toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-400">{t('Today vs Yesterday', 'आज बनाम कल')}</p>
                <p className="font-display text-xl font-bold text-amber-300">
                  {data.networkPerformance.messagesToday.toLocaleString()}
                  {data.networkPerformance.dailyVsYesterdayPct !== null && (
                    <span className="ml-1.5 font-mono text-xs text-slate-300">
                      ({data.networkPerformance.dailyVsYesterdayPct >= 0 ? '+' : ''}
                      {data.networkPerformance.dailyVsYesterdayPct}%)
                    </span>
                  )}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-400">{t('Weekly Volume', 'साप्ताहिक संदेश')}</p>
                <p className="font-display text-xl font-bold text-white">
                  {data.networkPerformance.messagesThisWeek.toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-slate-400">{t('Daily Share of Week', 'साप्ताहिक हिस्सा')}</p>
                <p className="font-display text-xl font-bold text-emerald-300">
                  {data.networkPerformance.dailyVsWeeklySharePct}%
                </p>
              </div>
            </div>
          </section>

          {/* Selected Group & Head-to-Head vs Global #1 */}
          {(data.selectedGroup || data.userVsGlobalOne) && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {data.selectedGroup && (
                <section className="glass-panel rounded-2xl p-5 space-y-3 tabular-nums">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-base font-bold text-white">
                      {data.selectedGroup.title}
                    </h2>
                    <button
                      type="button"
                      onClick={() => onSelectGroup(data.selectedGroup!.id)}
                      className="text-xs font-semibold text-amber-300 hover:underline"
                    >
                      Open Studio →
                    </button>
                  </div>
                  <p className="font-mono text-xs text-slate-400">
                    Rank #{data.selectedGroup.rank ?? '—'} · Score {data.selectedGroup.score.toFixed(1)} ·{' '}
                    {data.selectedGroup.memberCount.toLocaleString()} members
                  </p>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-xl bg-white/[0.03] p-2.5">
                      <p className="text-[10px] text-slate-400">Today</p>
                      <p className="font-bold text-amber-300">{data.selectedGroup.messagesToday}</p>
                    </div>
                    <div className="rounded-xl bg-white/[0.03] p-2.5">
                      <p className="text-[10px] text-slate-400">Week</p>
                      <p className="font-bold text-sky-300">{data.selectedGroup.messagesThisWeek}</p>
                    </div>
                    <div className="rounded-xl bg-white/[0.03] p-2.5">
                      <p className="text-[10px] text-slate-400">Total</p>
                      <p className="font-bold text-white">{data.selectedGroup.totalMessages}</p>
                    </div>
                  </div>
                </section>
              )}

              {data.userVsGlobalOne && (
                <section className="glass-panel rounded-2xl p-5 space-y-3 tabular-nums">
                  <div className="flex items-center gap-2">
                    <Swords className="h-4.5 w-4.5 text-amber-400" />
                    <h2 className="font-display text-base font-bold text-white">
                      {t('Head-to-Head vs Global #1', 'ग्लोबल #1 से आमने-सामने तुलना')}
                    </h2>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-xl border border-sky-400/25 bg-[#081024] p-3">
                      <p className="font-mono text-[10px] text-sky-300 uppercase">Target User</p>
                      <p className="mt-0.5 font-bold text-white truncate">
                        #{data.userVsGlobalOne.user.globalRank} · {data.userVsGlobalOne.user.displayName}
                      </p>
                      <p className="mt-1 font-mono text-slate-400">
                        {data.userVsGlobalOne.user.xp.toLocaleString()} XP · Lv.{data.userVsGlobalOne.user.level}
                      </p>
                    </div>
                    {data.userVsGlobalOne.globalNumberOne && (
                      <div className="rounded-xl border border-amber-400/25 bg-[#081024] p-3">
                        <p className="font-mono text-[10px] text-amber-300 uppercase">Global #1</p>
                        <p className="mt-0.5 font-bold text-white truncate">
                          #1 · {data.userVsGlobalOne.globalNumberOne.displayName}
                        </p>
                        <p className="mt-1 font-mono text-slate-400">
                          {data.userVsGlobalOne.globalNumberOne.xp.toLocaleString()} XP · Lv.
                          {data.userVsGlobalOne.globalNumberOne.level}
                        </p>
                      </div>
                    )}
                  </div>
                  <p className="font-mono text-[11px] text-slate-300">
                    XP Gap to #1: <strong className="text-amber-300">{data.userVsGlobalOne.xpGapToNumberOne.toLocaleString()} XP</strong> ·
                    Messages Gap: <strong className="text-sky-300">{data.userVsGlobalOne.messagesGapToNumberOne.toLocaleString()}</strong>
                  </p>
                </section>
              )}
            </div>
          )}

          {/* Gaining vs Losing Groups */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="glass-panel rounded-2xl p-5">
              <div className="mb-3 flex items-center gap-2">
                <ArrowUpRight className="h-4.5 w-4.5 text-emerald-400" />
                <h2 className="font-display text-base font-bold text-white">
                  {t('Groups Gaining Activity', 'बढ़ती गतिविधि वाले ग्रुप')}
                </h2>
              </div>
              {data.gainingGroups.length === 0 ? (
                <p className="text-xs text-slate-400">No positive message surges vs yesterday yet.</p>
              ) : (
                <div className="divide-y divide-white/[0.06] tabular-nums">
                  {data.gainingGroups.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => onSelectGroup(g.id)}
                      className="flex w-full items-center justify-between gap-3 py-2.5 text-left hover:bg-sky-500/[0.05]"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-white">
                          {g.currentRank ? `#${g.currentRank} · ` : ''}
                          {g.title}
                        </p>
                        <p className="font-mono text-[11px] text-slate-400">
                          Today {g.messagesToday} vs Prev {g.messagesYesterday}
                        </p>
                      </div>
                      <span className="font-mono text-xs font-bold text-emerald-400 shrink-0">
                        +{g.deltaMessages} msgs
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section className="glass-panel rounded-2xl p-5">
              <div className="mb-3 flex items-center gap-2">
                <ArrowDownRight className="h-4.5 w-4.5 text-rose-400" />
                <h2 className="font-display text-base font-bold text-white">
                  {t('Groups Slowing Down', 'धीमी गतिविधि वाले ग्रुप')}
                </h2>
              </div>
              {data.losingGroups.length === 0 ? (
                <p className="text-xs text-slate-400">No declining groups compared to yesterday.</p>
              ) : (
                <div className="divide-y divide-white/[0.06] tabular-nums">
                  {data.losingGroups.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => onSelectGroup(g.id)}
                      className="flex w-full items-center justify-between gap-3 py-2.5 text-left hover:bg-sky-500/[0.05]"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-white">
                          {g.currentRank ? `#${g.currentRank} · ` : ''}
                          {g.title}
                        </p>
                        <p className="font-mono text-[11px] text-slate-400">
                          Today {g.messagesToday} vs Prev {g.messagesYesterday}
                        </p>
                      </div>
                      <span className="font-mono text-xs font-bold text-rose-400 shrink-0">
                        {g.deltaMessages} msgs
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Most Active Users Highlight */}
          <section className="glass-panel rounded-2xl p-5">
            <div className="mb-3 flex items-center gap-2">
              <Users className="h-4.5 w-4.5 text-sky-400" />
              <h2 className="font-display text-base font-bold text-white">
                {t('Most Active Users in Insights', 'सबसे सक्रिय सदस्य')}
              </h2>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 tabular-nums">
              {data.mostActiveUsers.map((u) => (
                <button
                  key={u.telegramUserId}
                  type="button"
                  onClick={() => onSelectUser(u.telegramUserId)}
                  className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#081024] p-3 text-left hover:border-sky-400/40"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-white">
                      #{u.rank} · {u.displayName}
                    </p>
                    <p className="font-mono text-[10px] text-slate-400">
                      Lv.{u.level} · {u.totalMessages.toLocaleString()} msgs
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0 font-mono text-xs font-bold text-amber-300">
                    {u.xp.toLocaleString()} XP
                    <ArrowRight className="h-3.5 w-3.5 text-slate-500" />
                  </div>
                </button>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
};
