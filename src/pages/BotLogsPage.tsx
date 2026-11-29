import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Filter,
  RefreshCw,
  Search,
  Terminal,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AuditLogRecord } from '../types/api';

export const BotLogsPage: React.FC = () => {
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'success' | 'failure'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [selectedLog, setSelectedLog] = useState<AuditLogRecord | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const fetchLogs = useCallback(async (isAuto = false) => {
    if (!isAuto) setRefreshing(true);
    setError(null);
    try {
      const res = await apiRequest<{ logs: AuditLogRecord[] }>(
        `/api/telegram/logs?status=${statusFilter}&limit=150`
      );
      setLogs(res.logs || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch bot logs.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    fetchLogs(false);
  }, [fetchLogs]);

  useEffect(() => {
    if (!autoRefresh) return;
    const interval = setInterval(() => {
      fetchLogs(true);
    }, 8000);
    return () => clearInterval(interval);
  }, [autoRefresh, fetchLogs]);

  const filteredLogs = logs.filter((log) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    const actionMatch = log.action.toLowerCase().includes(q);
    const targetMatch = (log.targetType || '').toLowerCase().includes(q);
    const detailsMatch = JSON.stringify(log.details || {}).toLowerCase().includes(q);
    return actionMatch || targetMatch || detailsMatch;
  });

  const successCount = logs.filter((l) => l.status === 'success').length;
  const failureCount = logs.filter((l) => l.status === 'error' || l.status === 'rejected').length;

  const handleExportCsv = () => {
    const headers = ['id', 'action', 'target_type', 'target_id', 'status', 'ip_address', 'created_at', 'details'];
    const rows = filteredLogs.map((l) => [
      l.id,
      l.action,
      l.targetType,
      l.targetId ?? '',
      l.status,
      l.ipAddress ?? '',
      l.createdAt,
      JSON.stringify(l.details || {}),
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bot-webhook-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="relative overflow-hidden rounded-2xl border border-neutral-200 bg-white p-6 shadow-xs lg:p-8">
        <div className="absolute -top-24 -right-24 h-72 w-72 rounded-full bg-red-100/50 blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full bg-red-50 px-3 py-1 text-xs font-semibold text-red-700">
              <Terminal className="h-3.5 w-3.5" />
              Telegram Bot Inspector
            </div>
            <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-neutral-900 sm:text-3xl">
              Bot & Webhook Logs
            </h1>
            <p className="mt-1 text-sm text-neutral-600">
              Real-time telemetry of Telegram webhook deliveries, bot commands, update dispatches, and processing errors.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setAutoRefresh(!autoRefresh)}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors ${
                autoRefresh
                  ? 'bg-red-600 text-white shadow-xs'
                  : 'border border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100'
              }`}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${autoRefresh ? 'animate-spin' : ''}`} />
              {autoRefresh ? 'Live Polling (8s)' : 'Enable Live Polling'}
            </button>
            <button
              type="button"
              onClick={() => fetchLogs(false)}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-xl border border-neutral-200 bg-white px-3.5 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-xl bg-neutral-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-neutral-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-neutral-500">Total Log Entries</p>
            <Activity className="h-4.5 w-4.5 text-neutral-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-neutral-900 tabular-nums">
            {logs.length}
          </p>
          <p className="mt-1 text-[11px] text-neutral-500">Captured backend webhook events</p>
        </div>

        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-emerald-800">Successful Deliveries</p>
            <CheckCircle2 className="h-4.5 w-4.5 text-emerald-600" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-emerald-900 tabular-nums">
            {successCount}
          </p>
          <p className="mt-1 text-[11px] text-emerald-700">Processed without error</p>
        </div>

        <div className="rounded-2xl border border-red-200 bg-red-50/40 p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-red-800">Failures / Rejected</p>
            <AlertTriangle className="h-4.5 w-4.5 text-red-600" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-red-900 tabular-nums">
            {failureCount}
          </p>
          <p className="mt-1 text-[11px] text-red-700">Webhook errors or invalid secrets</p>
        </div>
      </div>

      {/* Filters and Search */}
      <div className="flex flex-col gap-3 rounded-2xl border border-neutral-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-1.5 p-1 bg-neutral-100 rounded-xl">
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              statusFilter === 'all'
                ? 'bg-white text-neutral-900 shadow-xs'
                : 'text-neutral-600 hover:text-neutral-900'
            }`}
          >
            All Logs ({logs.length})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('success')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              statusFilter === 'success'
                ? 'bg-white text-emerald-700 shadow-xs'
                : 'text-neutral-600 hover:text-neutral-900'
            }`}
          >
            Success ({successCount})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('failure')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              statusFilter === 'failure'
                ? 'bg-white text-red-700 shadow-xs'
                : 'text-neutral-600 hover:text-neutral-900'
            }`}
          >
            Failure / Rejected ({failureCount})
          </button>
        </div>

        <div className="relative min-w-[260px]">
          <Search className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-neutral-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search action or payload..."
            className="w-full rounded-xl border border-neutral-200 bg-neutral-50 py-2 pr-3 pl-9 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-red-600 focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      {/* Logs Table */}
      <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-xs">
        {loading ? (
          <div className="flex h-64 items-center justify-center">
            <div className="flex items-center gap-2 text-sm text-neutral-500">
              <RefreshCw className="h-5 w-5 animate-spin text-red-600" />
              Loading Telegram bot logs…
            </div>
          </div>
        ) : error ? (
          <div className="p-8 text-center text-sm text-red-600">{error}</div>
        ) : filteredLogs.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-12 text-center">
            <Terminal className="h-10 w-10 text-neutral-300" />
            <p className="mt-3 text-sm font-semibold text-neutral-800">No bot logs found</p>
            <p className="mt-1 text-xs text-neutral-500">
              Webhook updates or bot events will appear here instantly when received from Telegram.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-neutral-200 bg-neutral-50 font-semibold text-neutral-700">
                <tr>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Action Type</th>
                  <th className="px-4 py-3">Target</th>
                  <th className="px-4 py-3">Details / Payload</th>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3 text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {filteredLogs.map((log) => {
                  const isSuccess = log.status === 'success';
                  return (
                    <tr key={log.id} className="hover:bg-neutral-50/80 transition-colors">
                      <td className="px-4 py-3 align-middle">
                        {isSuccess ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" />
                            Success
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-0.5 text-[11px] font-semibold text-red-700">
                            <XCircle className="h-3 w-3" />
                            {log.status === 'rejected' ? 'Rejected' : 'Error'}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 align-middle font-mono font-medium text-neutral-900">
                        {log.action}
                      </td>
                      <td className="px-4 py-3 align-middle text-neutral-600">
                        {log.targetType} {log.targetId ? `(#${log.targetId})` : ''}
                      </td>
                      <td className="px-4 py-3 align-middle max-w-xs truncate text-neutral-500">
                        {log.details ? JSON.stringify(log.details) : '—'}
                      </td>
                      <td className="px-4 py-3 align-middle font-mono text-neutral-500 tabular-nums">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 align-middle text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedLog(log)}
                          className="rounded-lg border border-neutral-200 bg-white px-2.5 py-1 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 hover:text-red-600"
                        >
                          View JSON
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* JSON Inspector Modal */}
      {selectedLog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-neutral-950/60 backdrop-blur-xs"
            onClick={() => setSelectedLog(null)}
          />
          <div className="relative z-10 w-full max-w-xl rounded-2xl border border-neutral-200 bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-neutral-200 pb-4">
              <div className="flex items-center gap-2">
                <Terminal className="h-5 w-5 text-red-600" />
                <div>
                  <h3 className="font-display text-base font-bold text-neutral-900">
                    Log Entry #{selectedLog.id}
                  </h3>
                  <p className="text-xs font-mono text-neutral-500">{selectedLog.action}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
              >
                ✕
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2 rounded-xl bg-neutral-50 p-3">
                <div>
                  <span className="font-semibold text-neutral-500">Status:</span>{' '}
                  <span className={selectedLog.status === 'success' ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                    {selectedLog.status.toUpperCase()}
                  </span>
                </div>
                <div>
                  <span className="font-semibold text-neutral-500">Target Type:</span>{' '}
                  {selectedLog.targetType} {selectedLog.targetId ? `(#${selectedLog.targetId})` : ''}
                </div>
                <div>
                  <span className="font-semibold text-neutral-500">Timestamp:</span>{' '}
                  <span className="font-mono tabular-nums">{new Date(selectedLog.createdAt).toLocaleString()}</span>
                </div>
                <div>
                  <span className="font-semibold text-neutral-500">IP Address:</span>{' '}
                  <span className="font-mono">{selectedLog.ipAddress || 'Internal'}</span>
                </div>
              </div>

              <div>
                <p className="mb-1 font-semibold text-neutral-700">Detailed JSON Payload:</p>
                <pre className="max-h-72 overflow-y-auto rounded-xl bg-neutral-950 p-4 font-mono text-[11px] text-neutral-200">
                  {JSON.stringify(selectedLog.details || {}, null, 2)}
                </pre>
              </div>
            </div>

            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
              >
                Close Inspector
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
