import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  Download,
  Megaphone,
  Radio,
  ShieldAlert,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiRequest } from '../lib/api';
import type { AnalyticsResponse, AnalyticsSummaryResponse } from '../types/api';

function daysAgoIso(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export const AnalyticsPage: React.FC = () => {
  const [timeframe, setTimeframe] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [summary, setSummary] = useState<AnalyticsSummaryResponse | null>(null);
  const [seriesData, setSeriesData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      const summaryUrl = qs.toString() ? `/api/analytics/summary?${qs.toString()}` : '/api/analytics/summary';
      const [sumRes, tfRes] = await Promise.all([
        apiRequest<AnalyticsSummaryResponse>(summaryUrl),
        apiRequest<AnalyticsResponse>(`/api/analytics?timeframe=${timeframe}`),
      ]);
      setSummary(sumRes);
      setSeriesData(tfRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load analytics.');
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, timeframe]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  const exportCsv = () => {
    if (!summary) return;
    const header = [
      'Rank',
      'Group Title',
      'Username',
      'Country',
      'Members',
      'All-Time Score',
      'XP',
      'Level',
      'Verified Events',
      'Net Growth',
      'Bot Status',
    ].join(',');
    const rows = summary.groupPerformance.map((g) =>
      [
        g.rank ?? '',
        `"${g.title.replace(/"/g, '""')}"`,
        g.username ? `@${g.username}` : '',
        g.countryCode ?? '',
        g.memberCount,
        g.allTimeScore.toFixed(2),
        g.xp,
        g.level,
        g.totalVerifiedEvents,
        g.netGrowth,
        g.botStatus,
      ].join(',')
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `krish-analytics-performance-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const broadcastChartData = summary
    ? [
        {
          name: 'Groups',
          Sent: summary.broadcastStats.groups.sentDeliveries,
          Failed: summary.broadcastStats.groups.failedDeliveries,
        },
        {
          name: 'Channels',
          Sent: summary.broadcastStats.channels.sentDeliveries,
          Failed: summary.broadcastStats.channels.failedDeliveries,
        },
      ]
    : [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold tracking-wider text-red-600 uppercase">
            Verified Telemetry & Reports
          </p>
          <h1 className="font-display text-2xl font-bold text-neutral-900">
            Platform Analytics
          </h1>
          <p className="text-xs text-neutral-500">
            Real PostgreSQL aggregates across verified groups, channels, member growth, anti-spam integrity, and broadcast deliveries.
          </p>
        </div>

        <button
          type="button"
          onClick={exportCsv}
          disabled={!summary}
          className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5 text-red-600" />
          Export Performance CSV
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-white p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-neutral-500">Date Filter:</span>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs"
          />
          <span className="text-xs text-neutral-400">to</span>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs"
          />
          <button
            type="button"
            onClick={() => {
              setFromDate(daysAgoIso(7));
              setToDate(new Date().toISOString().slice(0, 10));
            }}
            className="rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-semibold text-neutral-600 hover:bg-neutral-50"
          >
            7D
          </button>
          <button
            type="button"
            onClick={() => {
              setFromDate(daysAgoIso(30));
              setToDate(new Date().toISOString().slice(0, 10));
            }}
            className="rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-semibold text-neutral-600 hover:bg-neutral-50"
          >
            30D
          </button>
          {(fromDate || toDate) && (
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
              }}
              className="text-xs font-semibold text-red-600 hover:underline"
            >
              Reset
            </button>
          )}
        </div>

        <div className="flex rounded-lg bg-neutral-100 p-1">
          {(['daily', 'weekly', 'monthly'] as const).map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => setTimeframe(tf)}
              className={`rounded-md px-3 py-1 text-xs font-semibold capitalize ${
                timeframe === tf ? 'bg-red-600 text-white' : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              {tf}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}

      {/* KPIs */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-neutral-500">
            <span>Verified Groups</span>
            <Users className="h-4 w-4 text-red-600" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-neutral-900 tabular-nums">
            {(summary?.kpis.totalVerifiedGroups ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-neutral-500 tabular-nums">
            {(summary?.kpis.verifiedGroupMembers ?? 0).toLocaleString()} group members
          </p>
        </div>

        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-neutral-500">
            <span>Verified Channels</span>
            <Radio className="h-4 w-4 text-red-600" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-neutral-900 tabular-nums">
            {(summary?.kpis.totalVerifiedChannels ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-neutral-500 tabular-nums">
            {(summary?.kpis.verifiedChannelSubscribers ?? 0).toLocaleString()} subscribers
          </p>
        </div>

        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-neutral-500">
            <span>Broadcast Deliveries</span>
            <Megaphone className="h-4 w-4 text-red-600" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-neutral-900 tabular-nums">
            {(summary?.kpis.broadcastSent ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-neutral-500 tabular-nums">
            {(summary?.kpis.broadcastFailed ?? 0).toLocaleString()} failed · {summary?.kpis.broadcastJobsTotal ?? 0} jobs
          </p>
        </div>

        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-neutral-500">
            <span>Anti-Spam Integrity</span>
            <ShieldAlert className="h-4 w-4 text-red-600" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-neutral-900 tabular-nums">
            {(seriesData?.integrity.acceptedEvents ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-neutral-500 tabular-nums">
            {(seriesData?.integrity.rejectedEvents ?? 0).toLocaleString()} spam/duplicate blocked
          </p>
        </div>
      </section>

      {/* Multi-Bot Ecosystem Telemetry Strip */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-neutral-200 bg-white px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-50 text-red-600">
            <Bot className="h-4 w-4" />
          </div>
          <div>
            <p className="text-xs font-bold text-neutral-900">Multi-Bot Manager Telemetry</p>
            <p className="text-[11px] text-neutral-500">
              Verified connected bots and bot-scoped broadcast deliveries recorded in PostgreSQL.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-6 tabular-nums">
          <div>
            <p className="text-[10px] font-bold tracking-wider text-neutral-400 uppercase">
              Connected Bots
            </p>
            <p className="font-display text-lg font-bold text-neutral-900">
              {(summary?.kpis.connectedBotsCount ?? 0).toLocaleString()}
            </p>
          </div>
          <div>
            <p className="text-[10px] font-bold tracking-wider text-neutral-400 uppercase">
              Bot Broadcast Deliveries
            </p>
            <p className="font-display text-lg font-bold text-red-600">
              {(summary?.kpis.botBroadcastDeliveries ?? 0).toLocaleString()}
            </p>
          </div>
        </div>
      </section>

      {/* Charts */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Activity Trend */}
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <div className="mb-4 flex items-center gap-2">
            <Activity className="h-4.5 w-4.5 text-red-600" />
            <h2 className="font-display text-base font-bold text-neutral-900 capitalize">
              {timeframe} Verified Activity & Score
            </h2>
          </div>
          {loading && !seriesData ? (
            <div className="h-64 animate-pulse rounded-lg bg-neutral-100" />
          ) : !seriesData || seriesData.series.length === 0 ? (
            <p className="py-12 text-center text-xs text-neutral-500">
              No {timeframe} activity records captured yet.
            </p>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={seriesData.series}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                  <XAxis dataKey="periodKey" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Area
                    type="monotone"
                    dataKey="messages"
                    name="Messages"
                    stroke="#DC2626"
                    fill="#FEE2E2"
                    strokeWidth={2}
                  />
                  <Area
                    type="monotone"
                    dataKey="totalScore"
                    name="Score"
                    stroke="#111827"
                    fill="#F3F4F6"
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Broadcast Delivery Breakdown */}
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <div className="mb-4 flex items-center gap-2">
            <TrendingUp className="h-4.5 w-4.5 text-red-600" />
            <h2 className="font-display text-base font-bold text-neutral-900">
              Broadcast Delivery Statistics (Sent vs Failed)
            </h2>
          </div>
          {!summary ? (
            <div className="h-64 animate-pulse rounded-lg bg-neutral-100" />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={broadcastChartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                  <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                  <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="Sent" fill="#DC2626" radius={[6, 6, 0, 0]} />
                  <Bar dataKey="Failed" fill="#111827" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Group Performance Table */}
      <div className="rounded-xl border border-neutral-200 bg-white p-5">
        <h2 className="mb-3 font-display text-base font-bold text-neutral-900">
          Verified Group Performance Breakdown
        </h2>
        {!summary || summary.groupPerformance.length === 0 ? (
          <p className="text-xs text-neutral-500">No active verified groups available.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-[11px] font-semibold text-neutral-500 uppercase">
                  <th className="px-3 py-2.5">Rank</th>
                  <th className="px-3 py-2.5">Group</th>
                  <th className="px-3 py-2.5 text-right">Members</th>
                  <th className="px-3 py-2.5 text-right">Score</th>
                  <th className="px-3 py-2.5 text-right">XP / Lv</th>
                  <th className="px-3 py-2.5 text-right">Events</th>
                  <th className="px-3 py-2.5 text-right">Net Growth</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 tabular-nums">
                {summary.groupPerformance.map((g) => (
                  <tr key={g.id}>
                    <td className="px-3 py-2.5 font-mono font-bold text-red-700">
                      {g.rank ? `#${g.rank}` : '—'}
                    </td>
                    <td className="px-3 py-2.5 font-semibold text-neutral-900">
                      {g.title}
                      {g.countryCode && (
                        <span className="ml-2 font-mono text-[11px] text-neutral-400">
                          {g.countryCode}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right">{g.memberCount.toLocaleString()}</td>
                    <td className="px-3 py-2.5 text-right font-mono font-bold">
                      {g.allTimeScore.toFixed(1)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      Lv.{g.level} · {g.xp.toLocaleString()}
                    </td>
                    <td className="px-3 py-2.5 text-right">{g.totalVerifiedEvents.toLocaleString()}</td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold">
                      {g.netGrowth >= 0 ? `+${g.netGrowth}` : g.netGrowth}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
