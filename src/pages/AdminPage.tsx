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
  Wand2,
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

type AdminTab = 'overview' | 'users' | 'bots' | 'picwork' | 'rankings' | 'reports' | 'audit';

interface PicWorkAdminStatus {
  ok: boolean;
  engine: string;
  aiAvailable: boolean;
  aiError: string | null;
  tools: string[];
  recentOperationsCount: number;
}

interface PicWorkTelemetryLog {
  id: string;
  tool: string;
  source: string;
  status: 'success' | 'error';
  inputBytes: number;
  outputBytes: number;
  format: string;
  durationMs: number;
  summary: string;
  createdAt: string;
}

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
  const [picWorkStatus, setPicWorkStatus] = useState<PicWorkAdminStatus | null>(null);
  const [picWorkLogs, setPicWorkLogs] = useState<PicWorkTelemetryLog[]>([]);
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
      const [ov, usr, bts, rl, rep, aud, pwStat, pwLog] = await Promise.all([
        apiRequest<AdminOverviewResponse>('/api/admin/overview', { token }),
        apiRequest<{ users: AdminUserWithPermissions[] }>('/api/admin/users-permissions', { token }),
        apiRequest<{ bots: ConnectedBotRecord[] }>('/api/admin/bots', { token }),
        apiRequest<{ rules: ScoreRuleRecord[] }>('/api/admin/score-rules', { token }),
        apiRequest<{ reports: GroupReportRecord[] }>('/api/admin/reports?status=all', { token }),
        apiRequest<{ logs: AuditLogRecord[] }>('/api/admin/audit-logs', { token }),
        apiRequest<PicWorkAdminStatus>('/api/picwork/status', { token }).catch(() => null),
        apiRequest<{ recent: PicWorkTelemetryLog[] }>('/api/picwork/logs', { token }).catch(() => null),
      ]);
      setOverview(ov);
      setUsers(usr.users || []);
      setBots(bts.bots || []);
      setRules(rl.rules || []);
      setReports(rep.reports || []);
      setAuditLogs(aud.logs || []);
      setPicWorkStatus(pwStat);
      setPicWorkLogs(pwLog?.recent || []);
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
      <div className="glass-panel mx-auto max-w-md rounded-3xl p-8 text-center">
        <Shield className="mx-auto h-10 w-10 text-amber-400" />
        <h1 className="mt-3 font-display text-lg font-bold text-white">Admin Sign In Required</h1>
        <p className="mt-1 text-xs text-zinc-400">
          Sign in with an administrator account to access platform controls, user permissions, and backups.
        </p>
        <button
          type="button"
          onClick={onNavigateAuth}
          className="glass-btn-primary mt-4 inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-5 py-2 text-xs font-bold"
        >
          <LogIn className="h-3.5 w-3.5" /> Sign In
        </button>
      </div>
    );
  }

  if (profile?.role !== 'admin') {
    return (
      <div className="glass-panel mx-auto max-w-md rounded-3xl border border-rose-500/40 p-8 text-center">
        <Shield className="mx-auto h-10 w-10 text-rose-400" />
        <h1 className="mt-3 font-display text-lg font-bold text-white">Admin Access Restricted</h1>
        <p className="mt-1 text-xs text-zinc-300">
          Your current account role is <strong className="uppercase text-amber-300">{profile?.role || 'member'}</strong>. Only authorized administrators can access this console.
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
      <div className="glass-panel flex flex-wrap items-end justify-between gap-4 rounded-3xl p-6 text-white sm:p-8">
        <div>
          <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
            KRISH GROUP RANKING PRO · SUPER ADMIN CONTROL CENTER
          </p>
          <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
            Super Admin Control Center
          </h1>
          <p className="mt-2 max-w-2xl text-xs leading-relaxed text-zinc-300">
            Platform governance console for KRISH GROUP RANKING PRO. Manage users, broadcast permissions, PIC WORK BOT telemetry, scoring rules, moderation reports, webhooks, maintenance mode, and database backups.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('updates')}
              className="glass-btn-secondary inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5 text-purple-300" />
              Release Publisher
            </button>
          )}
          <button
            type="button"
            onClick={handleDownloadBackup}
            disabled={busy === 'backup'}
            className="glass-btn-primary inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            {busy === 'backup' ? 'Exporting…' : 'Database Backup (JSON)'}
          </button>
          <button
            type="button"
            onClick={loadAdminData}
            disabled={loading}
            className="glass-btn-secondary inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-950/35 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="flex items-center gap-2 rounded-2xl border border-emerald-500/35 bg-emerald-950/30 px-4 py-3 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{notice}</span>
        </div>
      )}

      {/* Tabs */}
      <div className="glass-panel flex flex-wrap gap-1.5 rounded-2xl p-2">
        {(
          [
            { id: 'overview', label: 'Overview & Health', icon: Activity },
            { id: 'users', label: `Users & Permissions (${users.length})`, icon: Users },
            { id: 'bots', label: `Connected Bots (${bots.length})`, icon: Bot },
            { id: 'picwork', label: 'PIC WORK BOT Engine', icon: Wand2 },
            { id: 'rankings', label: 'Rankings & Rules', icon: Sliders },
            { id: 'reports', label: `Reports (${overview?.counts.openReports ?? 0} open)`, icon: Flag },
            { id: 'audit', label: 'Audit Logs', icon: Database },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap transition ${
                active
                  ? 'bg-gradient-to-r from-amber-400 to-yellow-300 text-[#07070c] font-bold shadow'
                  : 'text-zinc-400 hover:bg-white/5 hover:text-white'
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
            <div className="glass-card-3d rounded-2xl p-4">
              <p className="text-[11px] font-semibold text-zinc-400">
                Users / Groups / Channels / Bots
              </p>
              <p className="mt-1 font-display text-2xl font-bold text-white tabular-nums">
                {overview.counts.users} / {overview.counts.groups} / {overview.counts.channels} /{' '}
                {overview.counts.connectedBots ?? bots.length}
              </p>
            </div>
            <div className="glass-card-3d rounded-2xl p-4">
              <p className="text-[11px] font-semibold text-zinc-400">PostgreSQL Health</p>
              <p className="mt-1 font-display text-2xl font-bold text-emerald-400 tabular-nums">
                {overview.systemHealth.dbLatencyMs} ms
              </p>
              <p className="text-[11px] text-zinc-400">Cloud SQL connected</p>
            </div>
            <div className="glass-card-3d rounded-2xl p-4">
              <p className="text-[11px] font-semibold text-zinc-400">Server Runtime</p>
              <p className="mt-1 font-display text-2xl font-bold text-amber-300 tabular-nums">
                {overview.systemHealth.memoryMb} MB
              </p>
              <p className="text-[11px] text-zinc-400 tabular-nums">
                Uptime {Math.floor(overview.systemHealth.uptimeSeconds / 60)}m · {overview.systemHealth.nodeVersion}
              </p>
            </div>
            <div className="glass-card-3d rounded-2xl p-4">
              <p className="text-[11px] font-semibold text-zinc-400">Broadcasts Sent / Failed</p>
              <p className="mt-1 font-display text-2xl font-bold text-purple-300 tabular-nums">
                {overview.counts.broadcastSent} / {overview.counts.broadcastFailed}
              </p>
              <p className="text-[11px] text-zinc-400">{overview.counts.broadcastJobs} total jobs</p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Maintenance Mode */}
            <div className="glass-panel rounded-2xl p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Wrench className="h-4.5 w-4.5 text-amber-400" />
                <h2 className="font-display text-base font-bold text-white">
                  Maintenance Mode
                </h2>
              </div>
              <label className="flex items-center justify-between rounded-xl border border-white/10 bg-[#0b0b14] p-3 text-xs font-semibold text-zinc-200">
                <span>Enable Maintenance Mode (Blocks non-admin writes)</span>
                <input
                  type="checkbox"
                  checked={maintEnabled}
                  onChange={(e) => setMaintEnabled(e.target.checked)}
                  className="h-4 w-4 accent-amber-400"
                />
              </label>
              <input
                type="text"
                value={maintMessage}
                onChange={(e) => setMaintMessage(e.target.value)}
                placeholder="Maintenance notice displayed to users…"
                className="glass-input w-full rounded-xl px-3 py-2 text-xs"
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
                className="glass-btn-primary inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Save Maintenance State
              </button>
            </div>

            {/* Webhook Management */}
            <div className="glass-panel rounded-2xl p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Webhook className="h-4.5 w-4.5 text-sky-400" />
                <h2 className="font-display text-base font-bold text-white">
                  Telegram Webhook Control
                </h2>
              </div>
              <p className="text-xs text-zinc-300">
                Status: <strong className="text-amber-300">{overview.integration.status}</strong> ·{' '}
                {overview.integration.reason}
              </p>
              {overview.integration.poller && (
                <div className="rounded-xl border border-white/10 bg-[#0b0b14] px-3 py-2 text-[11px] text-zinc-300 tabular-nums">
                  <span className="font-semibold text-white">Poller:</span>{' '}
                  {overview.integration.poller.started
                    ? overview.integration.poller.pausedForWebhook
                      ? 'Paused (Webhook active)'
                      : 'Active'
                    : 'Stopped'}{' '}
                  · Offset:{' '}
                  <span className="font-mono text-amber-300">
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
                className="glass-input w-full rounded-xl px-3 py-2 font-mono text-xs"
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
                  className="glass-btn-primary rounded-xl px-3.5 py-2 text-xs font-bold"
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
                  className="glass-btn-secondary rounded-xl px-3.5 py-2 text-xs font-semibold"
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
                  className="glass-btn-secondary rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  Poll Pending Updates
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
                  className="glass-btn-secondary rounded-xl px-3.5 py-2 text-xs font-semibold text-amber-300"
                >
                  Sync Scoped Menus
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Users, Roles & Per-User Broadcast Permissions */}
      {tab === 'users' && (
        <div className="glass-panel rounded-2xl p-5">
          <h2 className="mb-4 font-display text-base font-bold text-white">
            Users, Roles &amp; Broadcast Permissions
          </h2>
          <div className="space-y-3">
            {users.map((u) => (
              <div
                key={u.uid}
                className="flex flex-col justify-between gap-3 rounded-xl border border-white/10 bg-[#0b0b14] p-4 lg:flex-row lg:items-center"
              >
                <div>
                  <p className="text-sm font-bold text-white">
                    {u.displayName}{' '}
                    <span className="ml-1 font-mono text-[11px] font-semibold text-amber-300 uppercase">
                      {u.role}
                    </span>
                  </p>
                  <p className="text-xs text-zinc-400">
                    {u.email}
                    {u.telegramUserId ? ` · TG ID: ${u.telegramUserId}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-200">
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
                    className="glass-input rounded-lg px-2.5 py-1.5 font-semibold"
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
                      className="accent-amber-400"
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
                      className="accent-purple-400"
                    />
                    Channel Cast
                  </label>

                  <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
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
        <div className="glass-panel rounded-2xl p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-white">
                All Connected Telegram Bots ({bots.length})
              </h2>
              <p className="text-xs text-zinc-400">
                Server-verified @BotFather tokens encrypted with AES-256-GCM. Tokens are never exposed in responses or logs.
              </p>
            </div>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('bots')}
                className="glass-btn-secondary rounded-xl px-3.5 py-2 text-xs font-semibold"
              >
                Open Bot Manager
              </button>
            )}
          </div>
          {bots.length === 0 ? (
            <p className="text-xs text-zinc-400">No additional user-owned bots connected yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 text-[11px] font-semibold text-zinc-400 uppercase">
                    <th className="px-3 py-2">Bot</th>
                    <th className="px-3 py-2">Health</th>
                    <th className="px-3 py-2">Fingerprint</th>
                    <th className="px-3 py-2 text-right">Groups / Channels</th>
                    <th className="px-3 py-2 text-right">Broadcasts / Deliveries</th>
                    <th className="px-3 py-2 text-right">Last Verified</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/10 tabular-nums">
                  {bots.map((b) => (
                    <tr key={b.id}>
                      <td className="px-3 py-2.5">
                        <p className="font-semibold text-white">{b.displayName}</p>
                        <p className="font-mono text-[11px] text-zinc-400">
                          {b.username ? `@${b.username}` : `ID ${b.telegramBotId}`}
                          {b.ownerUid ? ` · Owner: ${b.ownerUid.slice(0, 8)}…` : ''}
                        </p>
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`font-mono text-[11px] font-bold uppercase ${
                            b.healthStatus === 'healthy' ? 'text-emerald-400' : 'text-amber-400'
                          }`}
                        >
                          {b.healthStatus}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-400">
                        {b.tokenFingerprint}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-200">
                        {b.groupsCount} / {b.channelsCount}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-200">
                        {b.totalBroadcasts} / {b.totalDeliveries}
                      </td>
                      <td className="px-3 py-2.5 text-right text-zinc-400">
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

      {/* TAB 2C: PIC WORK BOT Management & Telemetry */}
      {tab === 'picwork' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="glass-card-3d rounded-2xl p-4">
              <p className="text-[11px] font-semibold text-zinc-400">Processing Engine</p>
              <p className="mt-1 font-display text-base font-bold text-white">
                {picWorkStatus?.engine || 'PIC WORK BOT v4.0'}
              </p>
            </div>
            <div className="glass-card-3d rounded-2xl p-4">
              <p className="text-[11px] font-semibold text-zinc-400">Gemini Vision AI Key</p>
              <p
                className={`mt-1 font-display text-base font-bold ${
                  picWorkStatus?.aiAvailable ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {picWorkStatus?.aiAvailable ? 'Configured & Live' : 'Unavailable (Local Sharp Only)'}
              </p>
            </div>
            <div className="glass-card-3d rounded-2xl p-4 flex items-center justify-between">
              <div>
                <p className="text-[11px] font-semibold text-zinc-400">Active Tools</p>
                <p className="mt-1 font-display text-base font-bold text-purple-300 tabular-nums">
                  {picWorkStatus?.tools?.length ?? 9} Studio Endpoints
                </p>
              </div>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('pic-work')}
                  className="glass-btn-primary rounded-xl px-3 py-1.5 text-xs font-bold"
                >
                  Open Studio
                </button>
              )}
            </div>
          </div>

          <div className="glass-panel rounded-2xl p-5">
            <h2 className="mb-3 font-display text-base font-bold text-white">
              Recent PIC WORK BOT Operations ({picWorkLogs.length})
            </h2>
            {picWorkLogs.length === 0 ? (
              <p className="text-xs text-zinc-400">
                No image operations recorded in this server session yet. Process a photo in PIC WORK BOT Studio or via Telegram to inspect live timings and byte deltas.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[11px] font-semibold text-zinc-400 uppercase">
                      <th className="px-3 py-2">Tool</th>
                      <th className="px-3 py-2">Source</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Format / Size</th>
                      <th className="px-3 py-2 text-right">Duration</th>
                      <th className="px-3 py-2">Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10 tabular-nums">
                    {picWorkLogs.map((item) => (
                      <tr key={item.id}>
                        <td className="px-3 py-2 font-mono font-semibold text-amber-300">{item.tool}</td>
                        <td className="px-3 py-2 text-zinc-300 uppercase">{item.source}</td>
                        <td
                          className={`px-3 py-2 font-mono font-bold uppercase ${
                            item.status === 'success' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {item.status}
                        </td>
                        <td className="px-3 py-2 font-mono text-zinc-300">
                          {item.format} · {Math.round(item.outputBytes / 1024)} KB
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-sky-300">
                          {item.durationMs} ms
                        </td>
                        <td className="px-3 py-2 text-zinc-300">{item.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Rankings, Scoring Rules & XP/Achievements Sync */}
      {tab === 'rankings' && (
        <div className="space-y-6">
          <div className="glass-panel flex flex-wrap gap-2.5 rounded-2xl p-5">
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
              className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-bold"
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
              className="glass-btn-secondary rounded-xl px-4 py-2 text-xs font-semibold"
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
              className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-amber-300"
            >
              <Award className="h-3.5 w-3.5" /> Sync XP &amp; Achievements
            </button>
          </div>

          <div className="glass-panel rounded-2xl p-5">
            <h2 className="mb-3 font-display text-base font-bold text-white">
              Transparent Server Scoring Rules
            </h2>
            <div className="divide-y divide-white/10">
              {rules.map((r) => (
                <div key={r.ruleKey} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                  <div>
                    <p className="font-bold text-white">{r.label}</p>
                    <p className="text-zinc-400">{r.description}</p>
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
                      className="glass-input w-24 rounded-lg px-2.5 py-1.5 font-mono text-xs tabular-nums"
                    />
                    <span className="font-mono text-[11px] text-zinc-400">{r.unit}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Group Reports Moderation */}
      {tab === 'reports' && (
        <div className="glass-panel rounded-2xl p-5">
          <h2 className="mb-3 font-display text-base font-bold text-white">
            Submitted Group Reports ({reports.length})
          </h2>
          {reports.length === 0 ? (
            <p className="text-xs text-zinc-400">No group reports submitted.</p>
          ) : (
            <div className="space-y-3">
              {reports.map((rep) => (
                <div key={rep.id} className="rounded-xl border border-white/10 bg-[#0b0b14] p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-white">
                        #{rep.id} · {rep.groupTitle}
                      </span>
                      <span className="mx-2 text-zinc-500">·</span>
                      <span className="font-mono font-semibold text-rose-400 uppercase">
                        {rep.reason}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] font-bold uppercase text-amber-300">
                      {rep.status}
                    </span>
                  </div>
                  <p className="mt-2 text-zinc-300">{rep.details}</p>
                  <p className="mt-1 text-[11px] text-zinc-400">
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
                        className="glass-btn-secondary rounded-lg px-2.5 py-1 text-[11px] font-semibold capitalize"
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

      {/* TAB 5: Audit & Error Logs */}
      {tab === 'audit' && (
        <div className="glass-panel rounded-2xl p-5">
          <h2 className="mb-3 font-display text-base font-bold text-white">
            Security, Error &amp; Activity Audit Logs
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[11px] font-semibold text-zinc-400 uppercase">
                  <th className="px-3 py-2">Action</th>
                  <th className="px-3 py-2">Actor</th>
                  <th className="px-3 py-2">Target</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 tabular-nums">
                {auditLogs.slice(0, 60).map((log) => (
                  <tr key={log.id}>
                    <td className="px-3 py-2 font-mono font-semibold text-white">{log.action}</td>
                    <td className="px-3 py-2 text-zinc-300">{log.actorEmail || 'system'}</td>
                    <td className="px-3 py-2 font-mono text-zinc-400">
                      {log.targetType}
                      {log.targetId ? `:${log.targetId}` : ''}
                    </td>
                    <td
                      className={`px-3 py-2 font-mono font-bold uppercase ${
                        log.status === 'success' ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {log.status}
                    </td>
                    <td className="px-3 py-2 text-right text-zinc-400">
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
