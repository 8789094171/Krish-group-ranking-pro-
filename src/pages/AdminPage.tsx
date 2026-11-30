import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Award,
  Bot,
  CheckCircle2,
  Database,
  Download,
  Flag,
  LogIn,
  RefreshCw,
  Save,
  Shield,
  Sliders,
  Sparkles,
  Users,
  Webhook,
  Wrench,
} from 'lucide-react';
import type { RouteKey } from '../components/Layout';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type {
  AdminOverviewResponse,
  AdminUserWithPermissions,
  AuditLogRecord,
  ConnectedBotRecord,
  GroupReportRecord,
  IntegrationStatus,
  ScoreRuleRecord,
} from '../types/api';

interface AdminPageProps {
  integration: IntegrationStatus | null;
  onRefreshIntegration: () => void;
  onNavigateAuth: () => void;
  onNavigate?: (route: RouteKey) => void;
}

type AdminTab = 'overview' | 'users' | 'bots' | 'rankings' | 'reports' | 'audit';

export const AdminPage: React.FC<AdminPageProps> = ({
  integration,
  onRefreshIntegration,
  onNavigateAuth,
  onNavigate,
}) => {
  const { user, profile, getIdToken } = useAuth();
  const [tab, setTab] = useState<AdminTab>('overview');
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [users, setUsers] = useState<AdminUserWithPermissions[]>([]);
  const [bots, setBots] = useState<ConnectedBotRecord[]>([]);
  const [rules, setRules] = useState<ScoreRuleRecord[]>([]);
  const [reports, setReports] = useState<GroupReportRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Maintenance + Webhook form state
  const [maintEnabled, setMaintEnabled] = useState(false);
  const [maintMessage, setMaintMessage] = useState('');
  const [webhookUrl, setWebhookUrl] = useState(integration?.expectedWebhookUrl || '');

  const loadAdminData = useCallback(async () => {
    if (!user || profile?.role !== 'admin') return;
    setLoading(true);
    setError(null);
    try {
      const token = await getIdToken();
      const [ov, usr, bts, rl, rep, aud] = await Promise.all([
        apiRequest<AdminOverviewResponse>('/api/admin/overview', { token }),
        apiRequest<{ users: AdminUserWithPermissions[] }>('/api/admin/users-permissions', { token }),
        apiRequest<{ bots: ConnectedBotRecord[] }>('/api/admin/bots', { token }),
        apiRequest<{ rules: ScoreRuleRecord[] }>('/api/admin/score-rules', { token }),
        apiRequest<{ reports: GroupReportRecord[] }>('/api/admin/reports?status=all', { token }),
        apiRequest<{ logs: AuditLogRecord[] }>('/api/admin/audit-logs', { token }),
      ]);
      setOverview(ov);
      setUsers(usr.users || []);
      setBots(bts.bots || []);
      setRules(rl.rules || []);
      setReports(rep.reports || []);
      setAuditLogs(aud.logs || []);
      setMaintEnabled(ov.maintenanceMode.enabled);
      setMaintMessage(ov.maintenanceMode.message || '');
      if (ov.integration.expectedWebhookUrl && !webhookUrl) {
        setWebhookUrl(ov.integration.expectedWebhookUrl);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load admin console data.');
    } finally {
      setLoading(false);
    }
  }, [user, profile, getIdToken, webhookUrl]);

  useEffect(() => {
    loadAdminData();
  }, [loadAdminData]);

  if (!user) {
    return (
      <div className="mx-auto max-w-md rounded-2xl border border-neutral-200 bg-white p-8 text-center">
        <Shield className="mx-auto h-10 w-10 text-red-600" />
        <h1 className="mt-3 font-display text-lg font-bold text-neutral-900">Admin Sign In Required</h1>
        <p className="mt-1 text-xs text-neutral-500">
          Sign in with an administrator account to access platform controls, user permissions, and backups.
        </p>
        <button
          type="button"
          onClick={onNavigateAuth}
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
        >
          <LogIn className="h-3.5 w-3.5" /> Sign In
        </button>
      </div>
    );
  }

  if (profile?.role !== 'admin') {
    return (
      <div className="mx-auto max-w-md rounded-2xl border border-red-200 bg-red-50 p-8 text-center">
        <Shield className="mx-auto h-10 w-10 text-red-600" />
        <h1 className="mt-3 font-display text-lg font-bold text-red-900">Admin Access Restricted</h1>
        <p className="mt-1 text-xs text-red-800">
          Your current account role is <strong className="uppercase">{profile?.role || 'member'}</strong>. Only platform administrators can access this console.
        </p>
      </div>
    );
  }

  const runAction = async (key: string, fn: (token: string | null) => Promise<void>, okMsg: string) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await fn(token);
      setNotice(okMsg);
      await loadAdminData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Admin action failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleDownloadBackup = async () => {
    setBusy('backup');
    setError(null);
    try {
      const token = await getIdToken();
      const resp = await fetch('/api/admin/backup', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!resp.ok) throw new Error('Backup export failed.');
      const jsonText = await resp.text();
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `krish-ranking-pro-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice('Database JSON backup downloaded (secrets excluded).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download backup.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 rounded-3xl border border-amber-400/25 bg-[#080912] p-6 text-white shadow-[0_24px_60px_-28px_rgba(139,92,246,0.35)] sm:p-8">
        <div>
          <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
            KRISH GROUP RANKING PRO · SUPER ADMIN CONTROL CENTER
          </p>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
            Super Admin Control Center
          </h1>
          <p className="mt-2 max-w-2xl text-xs leading-relaxed text-slate-300">
            Platform governance console for KRISH GROUP RANKING PRO. Manage users, broadcast permissions, scoring rules, moderation reports, webhooks, maintenance mode, and database backups.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('updates')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Release Publisher
            </button>
          )}
          <button
            type="button"
            onClick={handleDownloadBackup}
            disabled={busy === 'backup'}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {busy === 'backup' ? 'Exporting…' : 'Database Backup (JSON)'}
          </button>
          <button
            type="button"
            onClick={loadAdminData}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 rounded-xl border border-neutral-200 bg-white p-1.5">
        {(
          [
            { id: 'overview', label: 'Overview & Health', icon: Activity },
            { id: 'users', label: `Users & Permissions (${users.length})`, icon: Users },
            { id: 'bots', label: `Connected Bots (${bots.length})`, icon: Bot },
            { id: 'rankings', label: 'Rankings & Rules', icon: Sliders },
            { id: 'reports', label: `Reports (${overview?.counts.openReports ?? 0} open)`, icon: Flag },
            { id: 'audit', label: 'Audit Logs', icon: Database },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                tab === t.id
                  ? 'bg-red-600 text-white'
                  : 'text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Overview, System Health, Maintenance Mode, Webhook */}
      {tab === 'overview' && overview && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <p className="text-[11px] font-semibold text-neutral-500">
                Users / Groups / Channels / Bots
              </p>
              <p className="mt-1 font-display text-2xl font-bold text-neutral-900 tabular-nums">
                {overview.counts.users} / {overview.counts.groups} / {overview.counts.channels} /{' '}
                {overview.counts.connectedBots ?? bots.length}
              </p>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <p className="text-[11px] font-semibold text-neutral-500">PostgreSQL Health</p>
              <p className="mt-1 font-display text-2xl font-bold text-emerald-700 tabular-nums">
                {overview.systemHealth.dbLatencyMs} ms
              </p>
              <p className="text-[11px] text-neutral-500">Cloud SQL connected</p>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <p className="text-[11px] font-semibold text-neutral-500">Server Runtime</p>
              <p className="mt-1 font-display text-2xl font-bold text-neutral-900 tabular-nums">
                {overview.systemHealth.memoryMb} MB
              </p>
              <p className="text-[11px] text-neutral-500 tabular-nums">
                Uptime {Math.floor(overview.systemHealth.uptimeSeconds / 60)}m · {overview.systemHealth.nodeVersion}
              </p>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <p className="text-[11px] font-semibold text-neutral-500">Broadcasts Sent / Failed</p>
              <p className="mt-1 font-display text-2xl font-bold text-neutral-900 tabular-nums">
                {overview.counts.broadcastSent} / {overview.counts.broadcastFailed}
              </p>
              <p className="text-[11px] text-neutral-500">{overview.counts.broadcastJobs} total jobs</p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Maintenance Mode */}
            <div className="rounded-xl border border-neutral-200 bg-white p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Wrench className="h-4.5 w-4.5 text-red-600" />
                <h2 className="font-display text-base font-bold text-neutral-900">
                  Maintenance Mode
                </h2>
              </div>
              <label className="flex items-center justify-between rounded-lg border border-neutral-200 p-3 text-xs font-semibold">
                <span>Enable Maintenance Mode (Blocks non-admin writes)</span>
                <input
                  type="checkbox"
                  checked={maintEnabled}
                  onChange={(e) => setMaintEnabled(e.target.checked)}
                  className="h-4 w-4 accent-red-600"
                />
              </label>
              <input
                type="text"
                value={maintMessage}
                onChange={(e) => setMaintMessage(e.target.value)}
                placeholder="Maintenance notice displayed to users…"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
              />
              <button
                type="button"
                disabled={busy === 'maint'}
                onClick={() =>
                  runAction(
                    'maint',
                    async (token) => {
                      await apiRequest('/api/admin/system/maintenance', {
                        method: 'PUT',
                        token,
                        body: { enabled: maintEnabled, message: maintMessage },
                      });
                      onRefreshIntegration();
                    },
                    `Maintenance mode ${maintEnabled ? 'enabled' : 'disabled'}.`
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Save Maintenance State
              </button>
            </div>

            {/* Webhook Management */}
            <div className="rounded-xl border border-neutral-200 bg-white p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Webhook className="h-4.5 w-4.5 text-red-600" />
                <h2 className="font-display text-base font-bold text-neutral-900">
                  Telegram Webhook Control
                </h2>
              </div>
              <p className="text-xs text-neutral-600">
                Status: <strong className="text-red-700">{overview.integration.status}</strong> ·{' '}
                {overview.integration.reason}
              </p>
              {overview.integration.poller && (
                <div className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-[11px] text-neutral-600 tabular-nums">
                  <span className="font-semibold text-neutral-800">Poller:</span>{' '}
                  {overview.integration.poller.started
                    ? overview.integration.poller.pausedForWebhook
                      ? 'Paused (Webhook active)'
                      : 'Active'
                    : 'Stopped'}{' '}
                  · Offset:{' '}
                  <span className="font-mono">
                    {overview.integration.poller.lastAcknowledgedOffset ?? '—'}
                  </span>{' '}
                  · Dead-lettered: {overview.integration.poller.deadLetteredCount}
                  {overview.integration.poller.lastPollAt && (
                    <>
                      {' '}
                      · Last poll:{' '}
                      {new Date(overview.integration.poller.lastPollAt).toLocaleTimeString()}
                    </>
                  )}
                </div>
              )}
              <input
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://your-public-domain/api/telegram/webhook"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-xs"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy === 'set-webhook'}
                  onClick={() =>
                    runAction(
                      'set-webhook',
                      async (token) => {
                        await apiRequest('/api/admin/telegram/set-webhook', {
                          method: 'POST',
                          token,
                          body: { webhookUrl },
                        });
                        onRefreshIntegration();
                      },
                      'Telegram webhook registered.'
                    )
                  }
                  className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700"
                >
                  Register Webhook
                </button>
                <button
                  type="button"
                  disabled={busy === 'del-webhook'}
                  onClick={() =>
                    runAction(
                      'del-webhook',
                      async (token) => {
                        await apiRequest('/api/admin/telegram/delete-webhook', {
                          method: 'POST',
                          token,
                        });
                        onRefreshIntegration();
                      },
                      'Webhook removed (polling mode active).'
                    )
                  }
                  className="rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
                >
                  Switch to Polling
                </button>
                <button
                  type="button"
                  disabled={busy === 'poll-now'}
                  onClick={() =>
                    runAction(
                      'poll-now',
                      async (token) => {
                        await apiRequest('/api/telegram/sync-updates', {
                          method: 'POST',
                          token,
                        });
                        onRefreshIntegration();
                      },
                      'Pending Telegram updates polled and processed.'
                    )
                  }
                  className="rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
                >
                  Poll Pending Updates Now
                </button>
                <button
                  type="button"
                  disabled={busy === 'sync-menus'}
                  onClick={() =>
                    runAction(
                      'sync-menus',
                      async (token) => {
                        await apiRequest('/api/admin/telegram/sync-commands', {
                          method: 'POST',
                          token,
                        });
                        onRefreshIntegration();
                      },
                      'Scoped Telegram bot command menus synced.'
                    )
                  }
                  className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
                >
                  Sync Scoped Bot Menus
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Users, Roles & Per-User Broadcast Permissions */}
      {tab === 'users' && (
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <h2 className="mb-4 font-display text-base font-bold text-neutral-900">
            Users, Roles & Broadcast Permissions
          </h2>
          <div className="space-y-3">
            {users.map((u) => (
              <div
                key={u.uid}
                className="flex flex-col justify-between gap-3 rounded-lg border border-neutral-200 p-4 lg:flex-row lg:items-center"
              >
                <div>
                  <p className="text-sm font-bold text-neutral-900">
                    {u.displayName}{' '}
                    <span className="ml-1 font-mono text-[11px] font-semibold text-red-600 uppercase">
                      {u.role}
                    </span>
                  </p>
                  <p className="text-xs text-neutral-500">
                    {u.email}
                    {u.telegramUserId ? ` · TG ID: ${u.telegramUserId}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <select
                    value={u.role}
                    onChange={(e) =>
                      runAction(
                        `role:${u.uid}`,
                        async (token) => {
                          await apiRequest(`/api/admin/users/${u.uid}/role`, {
                            method: 'PATCH',
                            token,
                            body: { role: e.target.value },
                          });
                        },
                        `Updated role for ${u.email}.`
                      )
                    }
                    className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 font-semibold"
                  >
                    <option value="member">member</option>
                    <option value="moderator">moderator</option>
                    <option value="admin">admin</option>
                  </select>

                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={u.permissions.canBroadcastGroups}
                      onChange={(e) =>
                        runAction(
                          `perm-g:${u.uid}`,
                          async (token) => {
                            await apiRequest(`/api/admin/users/${u.uid}/permissions`, {
                              method: 'PATCH',
                              token,
                              body: { canBroadcastGroups: e.target.checked },
                            });
                          },
                          `Updated group broadcast access for ${u.email}.`
                        )
                      }
                      className="accent-red-600"
                    />
                    Group Cast
                  </label>

                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={u.permissions.canBroadcastChannels}
                      onChange={(e) =>
                        runAction(
                          `perm-c:${u.uid}`,
                          async (token) => {
                            await apiRequest(`/api/admin/users/${u.uid}/permissions`, {
                              method: 'PATCH',
                              token,
                              body: { canBroadcastChannels: e.target.checked },
                            });
                          },
                          `Updated channel broadcast access for ${u.email}.`
                        )
                      }
                      className="accent-red-600"
                    />
                    Channel Cast
                  </label>

                  <span className="font-mono text-[11px] text-neutral-500">
                    Quota: {u.permissions.dailyBroadcastLimit}/day
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 2B: Connected Multi-Bots Oversight */}
      {tab === 'bots' && (
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-neutral-900">
                All Connected Telegram Bots ({bots.length})
              </h2>
              <p className="text-xs text-neutral-500">
                Server-verified @BotFather tokens encrypted with AES-256-GCM. Tokens are never exposed in responses or logs.
              </p>
            </div>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('bots')}
                className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
              >
                Open Bot Manager
              </button>
            )}
          </div>
          {bots.length === 0 ? (
            <p className="text-xs text-neutral-500">
              No additional user-owned bots connected yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-neutral-200 bg-neutral-50 text-[11px] font-semibold text-neutral-500 uppercase">
                    <th className="px-3 py-2">Bot</th>
                    <th className="px-3 py-2">Health</th>
                    <th className="px-3 py-2">Fingerprint</th>
                    <th className="px-3 py-2 text-right">Groups / Channels</th>
                    <th className="px-3 py-2 text-right">Broadcasts / Deliveries</th>
                    <th className="px-3 py-2 text-right">Last Verified</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 tabular-nums">
                  {bots.map((b) => (
                    <tr key={b.id}>
                      <td className="px-3 py-2.5">
                        <p className="font-semibold text-neutral-900">{b.displayName}</p>
                        <p className="font-mono text-[11px] text-neutral-500">
                          {b.username ? `@${b.username}` : `ID ${b.telegramBotId}`}
                          {b.ownerUid ? ` · Owner: ${b.ownerUid.slice(0, 8)}…` : ''}
                        </p>
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`font-mono text-[11px] font-bold uppercase ${
                            b.healthStatus === 'healthy' ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {b.healthStatus}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-neutral-500">
                        {b.tokenFingerprint}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono">
                        {b.groupsCount} / {b.channelsCount}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono">
                        {b.totalBroadcasts} / {b.totalDeliveries}
                      </td>
                      <td className="px-3 py-2.5 text-right text-neutral-500">
                        {b.lastVerifiedAt ? new Date(b.lastVerifiedAt).toLocaleString() : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Rankings, Scoring Rules & XP/Achievements Sync */}
      {tab === 'rankings' && (
        <div className="space-y-6">
          <div className="flex flex-wrap gap-2 rounded-xl border border-neutral-200 bg-white p-5">
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() =>
                runAction(
                  'recalc',
                  async (token) => {
                    await apiRequest('/api/admin/rankings/recalculate', { method: 'POST', token });
                  },
                  'All rankings recalculated from verified activity events.'
                )
              }
              className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
            >
              Recalculate All Rankings
            </button>
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() =>
                runAction(
                  'snapshot',
                  async (token) => {
                    await apiRequest('/api/admin/snapshots/capture', {
                      method: 'POST',
                      token,
                      body: { periodType: 'all_time' },
                    });
                  },
                  'All-time ranking snapshot captured.'
                )
              }
              className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
            >
              Capture Ranking Snapshot
            </button>
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() =>
                runAction(
                  'xp-sync',
                  async (token) => {
                    await apiRequest('/api/admin/achievements/sync', { method: 'POST', token });
                  },
                  'Synced XP, levels, and verified milestone badges for all groups.'
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
            >
              <Award className="h-3.5 w-3.5" /> Sync XP & Achievements
            </button>
          </div>

          <div className="rounded-xl border border-neutral-200 bg-white p-5">
            <h2 className="mb-3 font-display text-base font-bold text-neutral-900">
              Transparent Server Scoring Rules
            </h2>
            <div className="divide-y divide-neutral-100">
              {rules.map((r) => (
                <div key={r.ruleKey} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                  <div>
                    <p className="font-bold text-neutral-900">{r.label}</p>
                    <p className="text-neutral-500">{r.description}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      step="0.5"
                      defaultValue={r.value}
                      onBlur={(e) => {
                        const nextVal = Number(e.target.value);
                        if (!Number.isFinite(nextVal) || nextVal === r.value) return;
                        runAction(
                          `rule:${r.ruleKey}`,
                          async (token) => {
                            await apiRequest(`/api/admin/score-rules/${r.ruleKey}`, {
                              method: 'PUT',
                              token,
                              body: { value: nextVal, isActive: r.isActive },
                            });
                          },
                          `Updated scoring rule "${r.label}" to ${nextVal}.`
                        );
                      }}
                      className="w-24 rounded-lg border border-neutral-300 px-2.5 py-1.5 font-mono text-xs"
                    />
                    <span className="font-mono text-[11px] text-neutral-500">{r.unit}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Group Reports Moderation */}
      {tab === 'reports' && (
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <h2 className="mb-3 font-display text-base font-bold text-neutral-900">
            Submitted Group Reports ({reports.length})
          </h2>
          {reports.length === 0 ? (
            <p className="text-xs text-neutral-500">No group reports submitted.</p>
          ) : (
            <div className="space-y-3">
              {reports.map((rep) => (
                <div key={rep.id} className="rounded-lg border border-neutral-200 p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-neutral-900">
                        #{rep.id} · {rep.groupTitle}
                      </span>
                      <span className="mx-2 text-neutral-300">·</span>
                      <span className="font-mono font-semibold text-red-600 uppercase">
                        {rep.reason}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] font-bold uppercase text-neutral-700">
                      {rep.status}
                    </span>
                  </div>
                  <p className="mt-2 text-neutral-700">{rep.details}</p>
                  <p className="mt-1 text-[11px] text-neutral-400">
                    By {rep.reporterEmail || 'user'} · {new Date(rep.createdAt).toLocaleString()}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {(['investigating', 'resolved', 'dismissed'] as const).map((nextStatus) => (
                      <button
                        key={nextStatus}
                        type="button"
                        onClick={() =>
                          runAction(
                            `rep:${rep.id}:${nextStatus}`,
                            async (token) => {
                              await apiRequest(`/api/admin/reports/${rep.id}`, {
                                method: 'PATCH',
                                token,
                                body: { status: nextStatus },
                              });
                            },
                            `Report #${rep.id} marked as ${nextStatus}.`
                          )
                        }
                        className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1 text-[11px] font-semibold capitalize hover:border-red-400 hover:text-red-700"
                      >
                        Mark {nextStatus}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 5: Audit Logs */}
      {tab === 'audit' && (
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <h2 className="mb-3 font-display text-base font-bold text-neutral-900">
            Security & Activity Audit Logs
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-[11px] font-semibold text-neutral-500 uppercase">
                  <th className="px-3 py-2">Action</th>
                  <th className="px-3 py-2">Actor</th>
                  <th className="px-3 py-2">Target</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 tabular-nums">
                {auditLogs.slice(0, 60).map((log) => (
                  <tr key={log.id}>
                    <td className="px-3 py-2 font-mono font-semibold text-neutral-900">{log.action}</td>
                    <td className="px-3 py-2 text-neutral-600">{log.actorEmail || 'system'}</td>
                    <td className="px-3 py-2 font-mono text-neutral-500">
                      {log.targetType}
                      {log.targetId ? `:${log.targetId}` : ''}
                    </td>
                    <td className="px-3 py-2 font-mono font-bold uppercase text-emerald-700">
                      {log.status}
                    </td>
                    <td className="px-3 py-2 text-right text-neutral-500">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
