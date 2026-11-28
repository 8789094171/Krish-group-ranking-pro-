import React, { useCallback, useEffect, useState } from 'react';
import { Download, FileSpreadsheet, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type { SnapshotReportRow } from '../types/api';

interface ReportsPageProps {
  onSelectGroup: (groupId: number) => void;
  onNavigateAuth: () => void;
}

export const ReportsPage: React.FC<ReportsPageProps> = ({ onSelectGroup, onNavigateAuth }) => {
  const { user, getIdToken } = useAuth();
  const [period, setPeriod] = useState<'all_time' | 'daily' | 'weekly' | 'monthly'>('all_time');
  const [snapshots, setSnapshots] = useState<SnapshotReportRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ snapshots: SnapshotReportRow[] }>(
        `/api/reports?period=${period}`
      );
      setSnapshots(res.snapshots || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load ranking reports.');
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const handleExportCsv = async () => {
    if (!user) {
      onNavigateAuth();
      return;
    }
    setExporting(true);
    setError(null);
    try {
      const token = await getIdToken();
      const resp = await fetch('/api/reports/export.csv', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(body.error || 'CSV export failed.');
      }
      const csv = await resp.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `krish-group-ranking-report-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export CSV.');
    } finally {
      setExporting(false);
    }
  };

  const handleExportSnapshotsCsv = () => {
    const header = [
      'Snapshot ID',
      'Period Type',
      'Period Key',
      'Rank',
      'Group Title',
      'Telegram Chat ID',
      'Score',
      'Members',
      'Active Participants',
      'Captured At',
    ].join(',');
    const lines = snapshots.map((s) =>
      [
        s.id,
        s.periodType,
        s.periodKey,
        s.rank,
        `"${s.groupTitle.replace(/"/g, '""')}"`,
        s.telegramChatId,
        s.totalScore.toFixed(2),
        s.memberCount,
        s.activeParticipants,
        s.capturedAt,
      ].join(',')
    );
    const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `krish-ranking-snapshots-${period}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold tracking-wider text-red-600 uppercase">
            Historical Audit & Exports
          </p>
          <h1 className="font-display text-2xl font-bold text-neutral-900">
            Ranking Reports & Snapshots
          </h1>
          <p className="text-xs text-neutral-500">
            Immutable PostgreSQL ranking snapshots captured from verified Telegram telemetry.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportSnapshotsCsv}
            disabled={snapshots.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5 text-red-600" />
            Export Snapshots CSV
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {exporting ? 'Exporting…' : 'Export Full Leaderboard CSV'}
          </button>
        </div>
      </div>

      {/* Period Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-white p-4">
        <div className="flex flex-wrap gap-1 rounded-lg bg-neutral-100 p-1">
          {(
            [
              { id: 'all_time', label: 'All-Time' },
              { id: 'daily', label: 'Daily' },
              { id: 'weekly', label: 'Weekly' },
              { id: 'monthly', label: 'Monthly' },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPeriod(p.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                period === p.id ? 'bg-red-600 text-white' : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={loadReports}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}

      {/* Table */}
      <div className="overflow-hidden rounded-xl border border-neutral-200 bg-white">
        {loading ? (
          <div className="p-8 text-center text-xs text-neutral-500">Loading snapshots…</div>
        ) : snapshots.length === 0 ? (
          <div className="p-10 text-center">
            <FileSpreadsheet className="mx-auto h-8 w-8 text-neutral-300" />
            <p className="mt-3 text-sm font-semibold text-neutral-900">
              No {period.replace('_', ' ')} snapshots captured yet
            </p>
            <p className="mt-1 text-xs text-neutral-500">
              Admins can capture official ranking snapshots anytime from the Admin Panel.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-[11px] font-semibold text-neutral-500 uppercase">
                  <th className="px-4 py-3">Period Key</th>
                  <th className="px-4 py-3">Rank</th>
                  <th className="px-4 py-3">Group</th>
                  <th className="px-4 py-3 text-right">Score</th>
                  <th className="px-4 py-3 text-right">Members</th>
                  <th className="px-4 py-3 text-right">Captured At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 tabular-nums">
                {snapshots.map((s) => (
                  <tr key={s.id} className="hover:bg-red-50/30">
                    <td className="px-4 py-3 font-mono text-neutral-600">{s.periodKey}</td>
                    <td className="px-4 py-3 font-mono font-bold text-red-700">#{s.rank}</td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => onSelectGroup(s.groupId)}
                        className="font-semibold text-neutral-900 hover:text-red-700"
                      >
                        {s.groupTitle}
                      </button>
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold">
                      {s.totalScore.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right">{s.memberCount.toLocaleString()}</td>
                    <td className="px-4 py-3 text-right text-neutral-500">
                      {new Date(s.capturedAt).toLocaleString()}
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
