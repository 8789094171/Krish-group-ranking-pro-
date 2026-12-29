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
import {
  deleteFirestoreStickerConfig,
  syncEmojiSystemToFirestore,
  type EmojiSlotSyncItem,
  type EmojiSystemSyncInput,
  type StickerMediaSyncItem,
} from '../lib/firestore-emoji';
import type {
  AdminOverviewResponse,
  AdminUserWithPermissions,
  AuditLogRecord,
  ConnectedBotRecord,
  EcosystemControlsPayload,
  GroupReportRecord,
  IntegrationStatus,
  ScoreRuleRecord,
  SeasonRecord,
} from '../types/api';

interface AdminPageProps {
  integration: IntegrationStatus | null;
  onRefreshIntegration: () => void;
  onNavigateAuth: () => void;
  onNavigate?: (route: RouteKey) => void;
}

type AdminTab =
  | 'overview'
  | 'ecosystem'
  | 'users'
  | 'bots'
  | 'emoji'
  | 'picwork'
  | 'rankings'
  | 'reports'
  | 'audit';

interface EmojiSystemResponse {
  ok: boolean;
  config: EmojiSystemSyncInput & { updatedAt?: string };
  stickers: StickerMediaSyncItem[];
  eligibility: {
    botConnected: boolean;
    botUsername: string | null;
    botId: number | null;
    customEmojiEnabled: boolean;
    fallbackMode: 'auto' | 'always_unicode';
    configuredCustomEmojiCount: number;
    verifiedCustomEmojiCount: number;
    unverifiedSlots: string[];
    telegramApiCheckOk: boolean;
    telegramApiCheckError: string | null;
    eligibleForVerifiedCustomEmojis: boolean;
    lastFallbackReason: string | null;
    lastFallbackAt: string | null;
  };
}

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
  const [emojiData, setEmojiData] = useState<EmojiSystemResponse | null>(null);
  const [slotKeyInput, setSlotKeyInput] = useState('crown');
  const [customEmojiIdInput, setCustomEmojiIdInput] = useState('');
  const [fallbackEmojiInput, setFallbackEmojiInput] = useState('👑');
  const [packUrlInput, setPackUrlInput] = useState('');
  const [stickerKeyInput, setStickerKeyInput] = useState('');
  const [stickerKindInput, setStickerKindInput] = useState<'static_sticker' | 'animated_sticker' | 'video_sticker' | 'animation'>('static_sticker');
  const [stickerFileIdInput, setStickerFileIdInput] = useState('');
  const [stickerEmojiInput, setStickerEmojiInput] = useState('🏆');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Maintenance + Webhook + Ecosystem form state
  const [maintEnabled, setMaintEnabled] = useState(false);
  const [maintMessage, setMaintMessage] = useState('');
  const [webhookUrl, setWebhookUrl] = useState(integration?.expectedWebhookUrl || '');
  const [ecoControls, setEcoControls] = useState<EcosystemControlsPayload | null>(null);
  const [aiTelemetry, setAiTelemetry] = useState<{ usedToday: number; totalCalls: number; failedCalls: number } | null>(
    null
  );
  const [seasons, setSeasons] = useState<SeasonRecord[]>([]);
  const [newSeasonTitle, setNewSeasonTitle] = useState('');

  const loadAdminData = useCallback(async () => {
    if (!user || profile?.role !== 'admin') return;
    setLoading(true);
    setError(null);
    try {
      const token = await getIdToken();
      const [ov, usr, bts, rl, rep, aud, pwStat, pwLog, emjSys, ecoRes, seasRes] = await Promise.all([
        apiRequest<AdminOverviewResponse>('/api/admin/overview', { token }),
        apiRequest<{ users: AdminUserWithPermissions[] }>('/api/admin/users-permissions', { token }),
        apiRequest<{ bots: ConnectedBotRecord[] }>('/api/admin/bots', { token }),
        apiRequest<{ rules: ScoreRuleRecord[] }>('/api/admin/score-rules', { token }),
        apiRequest<{ reports: GroupReportRecord[] }>('/api/admin/reports?status=all', { token }),
        apiRequest<{ logs: AuditLogRecord[] }>('/api/admin/audit-logs', { token }),
        apiRequest<PicWorkAdminStatus>('/api/picwork/status', { token }).catch(() => null),
        apiRequest<{ recent: PicWorkTelemetryLog[] }>('/api/picwork/logs', { token }).catch(() => null),
        apiRequest<EmojiSystemResponse>('/api/admin/emoji-system', { token }).catch(() => null),
        apiRequest<{
          ok: boolean;
          controls: EcosystemControlsPayload;
          aiTelemetry?: { usedToday: number; totalCalls: number; failedCalls: number };
        }>('/api/admin/ecosystem-controls', { token }).catch(() => null),
        apiRequest<{ ok: boolean; seasons: SeasonRecord[] }>('/api/admin/seasons', { token }).catch(() => null),
      ]);
      setOverview(ov);
      setUsers(usr.users || []);
      setBots(bts.bots || []);
      setRules(rl.rules || []);
      setReports(rep.reports || []);
      setAuditLogs(aud.logs || []);
      setPicWorkStatus(pwStat);
      setPicWorkLogs(pwLog?.recent || []);
      setEmojiData(emjSys);
      if (ecoRes?.controls) setEcoControls(ecoRes.controls);
      if (ecoRes?.aiTelemetry) setAiTelemetry(ecoRes.aiTelemetry);
      if (seasRes?.seasons) setSeasons(seasRes.seasons);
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
            { id: 'ecosystem', label: 'Ecosystem & Seasons', icon: Sparkles },
            { id: 'users', label: `Users & Permissions (${users.length})`, icon: Users },
            { id: 'bots', label: `Connected Bots (${bots.length})`, icon: Bot },
            { id: 'emoji', label: 'Emoji & Stickers', icon: Sparkles },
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

      {/* TAB 4b: Real Emoji, Sticker & Animation Studio */}
      {tab === 'emoji' && (
        <div className="space-y-6">
          <div className="glass-panel rounded-2xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-white">
                  Real Telegram Custom Emoji, Sticker &amp; Animation Studio
                </h2>
                <p className="mt-1 text-xs text-zinc-400">
                  Verifies numeric <code>custom_emoji_id</code> via <code>getCustomEmojiStickers</code>, validates media <code>file_id</code> via <code>getFile</code>, and falls back to native Unicode automatically.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy === 'emoji-probe'}
                  onClick={() =>
                    runAction(
                      'emoji-probe',
                      async (token) => {
                        await apiRequest('/api/admin/emoji-system/probe', { method: 'POST', token, body: {} });
                      },
                      'Telegram Custom Emoji API eligibility check completed.'
                    )
                  }
                  className="glass-btn-secondary inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Verify Bot Eligibility
                </button>
                <button
                  type="button"
                  disabled={busy === 'emoji-firebase-sync' || !emojiData}
                  onClick={() =>
                    runAction(
                      'emoji-firebase-sync',
                      async () => {
                        if (!emojiData) return;
                        await syncEmojiSystemToFirestore({
                          config: emojiData.config,
                          stickers: emojiData.stickers,
                        });
                      },
                      'Emoji & Sticker configuration synced to Firebase Firestore (emoji_configs + sticker_media_configs).'
                    )
                  }
                  className="glass-btn-primary inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold disabled:opacity-50"
                >
                  <Database className="h-3.5 w-3.5" /> Sync to Firebase
                </button>
              </div>
            </div>

            {emojiData && (
              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
                  <p className="text-[11px] font-semibold text-zinc-400">Telegram Custom Emoji Eligibility</p>
                  <p className={`mt-1 font-display text-sm font-bold ${emojiData.eligibility.eligibleForVerifiedCustomEmojis ? 'text-emerald-300' : 'text-amber-300'}`}>
                    {emojiData.eligibility.eligibleForVerifiedCustomEmojis
                      ? 'Verified Custom Emojis Active'
                      : 'Native Unicode Fallback Active'}
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-400">
                    {emojiData.eligibility.botConnected
                      ? `@${emojiData.eligibility.botUsername || emojiData.eligibility.botId}`
                      : 'Bot token not connected'}
                  </p>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
                  <p className="text-[11px] font-semibold text-zinc-400">Verified Emoji Slots</p>
                  <p className="mt-1 font-display text-sm font-bold text-white tabular-nums">
                    {emojiData.eligibility.verifiedCustomEmojiCount} / {Object.keys(emojiData.config.slots || {}).length} Slots
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-400">
                    Mode: <code className="text-amber-300">{emojiData.config.fallbackMode}</code>
                  </p>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
                  <p className="text-[11px] font-semibold text-zinc-400">Fallback &amp; API Diagnostics</p>
                  <p className="mt-1 text-xs text-zinc-200">
                    {emojiData.eligibility.telegramApiCheckError ||
                      emojiData.eligibility.lastFallbackReason ||
                      'No rejection errors recorded'}
                  </p>
                </div>
              </div>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy === 'emoji-mode'}
                onClick={() =>
                  runAction(
                    'emoji-mode',
                    async (token) => {
                      await apiRequest('/api/admin/emoji-system/settings', {
                        method: 'PUT',
                        token,
                        body: {
                          customEmojiEnabled: true,
                          fallbackMode: emojiData?.config.fallbackMode === 'always_unicode' ? 'auto' : 'always_unicode',
                        },
                      });
                    },
                    'Updated custom emoji fallback policy.'
                  )
                }
                className="glass-btn-secondary rounded-xl px-3 py-1.5 text-xs font-semibold"
              >
                {emojiData?.config.fallbackMode === 'always_unicode'
                  ? 'Switch to Auto Custom Emoji + Fallback'
                  : 'Force Native Unicode Mode'}
              </button>
            </div>
          </div>

          {/* Configure & Verify Custom Emoji Slot */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="glass-panel rounded-2xl p-5 space-y-3">
              <h3 className="font-display text-sm font-bold text-white">Verify &amp; Bind Custom Emoji Slot</h3>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <select
                  value={slotKeyInput}
                  onChange={(e) => setSlotKeyInput(e.target.value)}
                  className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
                >
                  {Object.keys(emojiData?.config.slots || { crown: 1, trophy: 1, diamond: 1, spark: 1, shield: 1, bolt: 1, star: 1, chart: 1, fire: 1, settings: 1 }).map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={customEmojiIdInput}
                  onChange={(e) => setCustomEmojiIdInput(e.target.value)}
                  placeholder="Numeric custom_emoji_id"
                  className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white placeholder:text-zinc-500"
                />
                <input
                  type="text"
                  value={fallbackEmojiInput}
                  onChange={(e) => setFallbackEmojiInput(e.target.value)}
                  placeholder="Unicode fallback"
                  className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white placeholder:text-zinc-500"
                />
              </div>
              <button
                type="button"
                disabled={busy === 'emoji-bind' || !customEmojiIdInput.trim()}
                onClick={() =>
                  runAction(
                    'emoji-bind',
                    async (token) => {
                      await apiRequest('/api/admin/emoji-system/emoji', {
                        method: 'POST',
                        token,
                        body: {
                          slotKey: slotKeyInput,
                          customEmojiId: customEmojiIdInput.trim(),
                          fallbackEmoji: fallbackEmojiInput.trim(),
                        },
                      });
                      setCustomEmojiIdInput('');
                    },
                    `Verified & saved custom emoji for "${slotKeyInput}".`
                  )
                }
                className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Verify via Telegram API &amp; Save
              </button>

              <div className="border-t border-white/10 pt-3">
                <label className="block text-[11px] font-semibold text-zinc-400">
                  Import Telegram Emoji/Sticker Pack (t.me/addemoji/... or shortname)
                </label>
                <div className="mt-1.5 flex gap-2">
                  <input
                    type="text"
                    value={packUrlInput}
                    onChange={(e) => setPackUrlInput(e.target.value)}
                    placeholder="https://t.me/addemoji/PackShortName"
                    className="flex-1 rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white placeholder:text-zinc-500"
                  />
                  <button
                    type="button"
                    disabled={busy === 'emoji-pack' || !packUrlInput.trim()}
                    onClick={() =>
                      runAction(
                        'emoji-pack',
                        async (token) => {
                          await apiRequest('/api/admin/emoji-system/emoji', {
                            method: 'POST',
                            token,
                            body: { packUrlOrName: packUrlInput.trim() },
                          });
                          setPackUrlInput('');
                        },
                        'Imported Telegram emoji/sticker pack.'
                      )
                    }
                    className="glass-btn-secondary rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
                  >
                    Import Pack
                  </button>
                </div>
              </div>
            </div>

            {/* Register Verified Sticker or Animation */}
            <div className="glass-panel rounded-2xl p-5 space-y-3">
              <h3 className="font-display text-sm font-bold text-white">Register Verified Sticker / Animation</h3>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <input
                  type="text"
                  value={stickerKeyInput}
                  onChange={(e) => setStickerKeyInput(e.target.value)}
                  placeholder="Key (e.g. welcome_crown)"
                  className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white placeholder:text-zinc-500"
                />
                <select
                  value={stickerKindInput}
                  onChange={(e) => setStickerKindInput(e.target.value as typeof stickerKindInput)}
                  className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
                >
                  <option value="static_sticker">Static Sticker (.webp)</option>
                  <option value="animated_sticker">Animated Sticker (.tgs)</option>
                  <option value="video_sticker">Video Sticker (.webm)</option>
                  <option value="animation">Animation / GIF</option>
                </select>
                <input
                  type="text"
                  value={stickerFileIdInput}
                  onChange={(e) => setStickerFileIdInput(e.target.value)}
                  placeholder="Telegram file_id"
                  className="sm:col-span-2 rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white placeholder:text-zinc-500"
                />
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={stickerEmojiInput}
                  onChange={(e) => setStickerEmojiInput(e.target.value)}
                  placeholder="Emoji"
                  className="w-20 rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
                />
                <button
                  type="button"
                  disabled={busy === 'sticker-add' || !stickerKeyInput.trim() || !stickerFileIdInput.trim()}
                  onClick={() =>
                    runAction(
                      'sticker-add',
                      async (token) => {
                        await apiRequest('/api/admin/emoji-system/sticker', {
                          method: 'POST',
                          token,
                          body: {
                            mediaKey: stickerKeyInput.trim(),
                            mediaKind: stickerKindInput,
                            fileId: stickerFileIdInput.trim(),
                            emoji: stickerEmojiInput.trim() || '✨',
                          },
                        });
                        setStickerKeyInput('');
                        setStickerFileIdInput('');
                      },
                      'Verified Telegram file_id via getFile and registered media.'
                    )
                  }
                  className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" /> Verify file_id &amp; Register
                </button>
              </div>
            </div>
          </div>

          {/* Slots Table + Sticker Registry Table */}
          <div className="glass-panel rounded-2xl p-5">
            <h3 className="mb-3 font-display text-sm font-bold text-white">Active Emoji Branding Slots</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 text-[11px] font-semibold text-zinc-400 uppercase">
                    <th className="px-3 py-2">Slot</th>
                    <th className="px-3 py-2">Fallback</th>
                    <th className="px-3 py-2">Custom Emoji ID</th>
                    <th className="px-3 py-2">Telegram API</th>
                    <th className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/10">
                  {Object.values((emojiData?.config.slots || {}) as Record<string, EmojiSlotSyncItem>).map((slot) => (
                    <tr key={slot.slotKey}>
                      <td className="px-3 py-2 font-mono font-semibold text-amber-300">{slot.slotKey}</td>
                      <td className="px-3 py-2 text-base">{slot.fallbackEmoji}</td>
                      <td className="px-3 py-2 font-mono text-zinc-300">{slot.customEmojiId || '— (Unicode)'}</td>
                      <td className="px-3 py-2">
                        <span className={`text-[11px] font-bold ${slot.verifiedByTelegramApi ? 'text-emerald-400' : 'text-zinc-400'}`}>
                          {slot.verifiedByTelegramApi ? 'VERIFIED' : 'UNICODE FALLBACK'}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {slot.customEmojiId && (
                          <button
                            type="button"
                            onClick={() =>
                              runAction(
                                `rm-slot-${slot.slotKey}`,
                                async (token) => {
                                  await apiRequest(`/api/admin/emoji-system/emoji/${slot.slotKey}`, {
                                    method: 'DELETE',
                                    token,
                                  });
                                },
                                `Reverted "${slot.slotKey}" to Unicode fallback.`
                              )
                            }
                            className="glass-btn-secondary rounded-lg px-2.5 py-1 text-[11px]"
                          >
                            Revert Unicode
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="glass-panel rounded-2xl p-5">
            <h3 className="mb-3 font-display text-sm font-bold text-white">
              Verified Stickers &amp; Animations ({emojiData?.stickers.length ?? 0})
            </h3>
            {(emojiData?.stickers.length ?? 0) === 0 ? (
              <p className="text-xs text-zinc-400">
                No custom stickers or animations registered yet. Use Telegram <code>/sticker add &lt;key&gt;</code> replying to any sticker/GIF, or add a verified <code>file_id</code> above.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[11px] font-semibold text-zinc-400 uppercase">
                      <th className="px-3 py-2">Key</th>
                      <th className="px-3 py-2">Kind</th>
                      <th className="px-3 py-2">Emoji</th>
                      <th className="px-3 py-2">file_id</th>
                      <th className="px-3 py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {emojiData?.stickers.map((st) => (
                      <tr key={st.mediaKey}>
                        <td className="px-3 py-2 font-mono font-semibold text-white">{st.mediaKey}</td>
                        <td className="px-3 py-2 font-mono text-purple-300">{st.mediaKind}</td>
                        <td className="px-3 py-2">{st.emoji}</td>
                        <td className="px-3 py-2 font-mono text-zinc-400">{st.fileId.slice(0, 28)}…</td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              runAction(
                                `rm-st-${st.mediaKey}`,
                                async (token) => {
                                  await apiRequest(`/api/admin/emoji-system/sticker/${st.mediaKey}`, {
                                    method: 'DELETE',
                                    token,
                                  });
                                  await deleteFirestoreStickerConfig(st.mediaKey).catch(() => {});
                                },
                                `Removed "${st.mediaKey}".`
                              )
                            }
                            className="glass-btn-secondary rounded-lg px-2.5 py-1 text-[11px] text-rose-300"
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4c: Ecosystem Controls, Missions, Rewards, AI Quotas & Seasons */}
      {tab === 'ecosystem' && ecoControls && (
        <div className="space-y-6">
          {/* AI Usage Telemetry Strip */}
          {aiTelemetry && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 tabular-nums">
              <div className="glass-card-3d rounded-2xl p-4">
                <p className="text-[11px] font-semibold text-zinc-400">AI Insights Used Today</p>
                <p className="mt-1 font-display text-2xl font-bold text-amber-300">
                  {aiTelemetry.usedToday} / {ecoControls.ai.dailyLimit}
                </p>
              </div>
              <div className="glass-card-3d rounded-2xl p-4">
                <p className="text-[11px] font-semibold text-zinc-400">Total Logged AI Calls</p>
                <p className="mt-1 font-display text-2xl font-bold text-sky-300">
                  {aiTelemetry.totalCalls.toLocaleString()}
                </p>
              </div>
              <div className="glass-card-3d rounded-2xl p-4">
                <p className="text-[11px] font-semibold text-zinc-400">Fallback / Failed Calls</p>
                <p className="mt-1 font-display text-2xl font-bold text-emerald-300">
                  {aiTelemetry.failedCalls.toLocaleString()}
                </p>
              </div>
            </div>
          )}

          {/* Feature Activation Switches & Rewards/AI Config */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="glass-panel rounded-2xl p-5 space-y-4">
              <h2 className="font-display text-base font-bold text-white">
                Module Feature Activation Controls
              </h2>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
                {(Object.keys(ecoControls.features) as Array<keyof EcosystemControlsPayload['features']>).map(
                  (fkey) => (
                    <label
                      key={fkey}
                      className="flex items-center justify-between rounded-xl border border-white/10 bg-[#0b0b14] px-3 py-2 text-zinc-200"
                    >
                      <span className="font-mono capitalize">{fkey}</span>
                      <input
                        type="checkbox"
                        checked={ecoControls.features[fkey]}
                        onChange={(e) =>
                          setEcoControls({
                            ...ecoControls,
                            features: { ...ecoControls.features, [fkey]: e.target.checked },
                          })
                        }
                        className="h-4 w-4 accent-amber-400"
                      />
                    </label>
                  )
                )}
              </div>
            </div>

            <div className="glass-panel rounded-2xl p-5 space-y-4">
              <h2 className="font-display text-base font-bold text-white">
                AI Quota &amp; Arena Economy Rates
              </h2>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <label className="col-span-2 flex items-center justify-between rounded-xl border border-white/10 bg-[#0b0b14] px-3 py-2 text-zinc-200">
                  <span>Enable AI Insights Generation</span>
                  <input
                    type="checkbox"
                    checked={ecoControls.ai.enabled}
                    onChange={(e) =>
                      setEcoControls({ ...ecoControls, ai: { ...ecoControls.ai, enabled: e.target.checked } })
                    }
                    className="h-4 w-4 accent-amber-400"
                  />
                </label>
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-400">Global AI Daily Limit</label>
                  <input
                    type="number"
                    min={1}
                    value={ecoControls.ai.dailyLimit}
                    onChange={(e) =>
                      setEcoControls({
                        ...ecoControls,
                        ai: { ...ecoControls.ai, dailyLimit: Number(e.target.value) },
                      })
                    }
                    className="glass-input w-full rounded-lg px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-400">Per-User AI Daily Limit</label>
                  <input
                    type="number"
                    min={1}
                    value={ecoControls.ai.userDailyLimit}
                    onChange={(e) =>
                      setEcoControls({
                        ...ecoControls,
                        ai: { ...ecoControls.ai, userDailyLimit: Number(e.target.value) },
                      })
                    }
                    className="glass-input w-full rounded-lg px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-400">Streak Freeze Cost (Coins)</label>
                  <input
                    type="number"
                    min={10}
                    value={ecoControls.rewards.streakFreezeCoinCost}
                    onChange={(e) =>
                      setEcoControls({
                        ...ecoControls,
                        rewards: { ...ecoControls.rewards, streakFreezeCoinCost: Number(e.target.value) },
                      })
                    }
                    className="glass-input w-full rounded-lg px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-400">Game Base XP Bonus</label>
                  <input
                    type="number"
                    min={5}
                    value={ecoControls.rewards.gameBaseXp}
                    onChange={(e) =>
                      setEcoControls({
                        ...ecoControls,
                        rewards: { ...ecoControls.rewards, gameBaseXp: Number(e.target.value) },
                      })
                    }
                    className="glass-input w-full rounded-lg px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Mission Configurator */}
          <div className="glass-panel rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-white">
                Dynamic Daily &amp; Weekly Mission Configurator
              </h2>
              <button
                type="button"
                disabled={busy === 'save-eco'}
                onClick={() =>
                  runAction(
                    'save-eco',
                    async (token) => {
                      await apiRequest('/api/admin/ecosystem-controls', {
                        method: 'PUT',
                        token,
                        body: {
                          features: ecoControls.features,
                          rewards: ecoControls.rewards,
                          ai: ecoControls.ai,
                          missions: ecoControls.missions,
                        },
                      });
                    },
                    'Saved ecosystem controls, AI quotas, rewards, and mission configuration.'
                  )
                }
                className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Save All Ecosystem Controls
              </button>
            </div>

            <div className="space-y-2.5">
              {ecoControls.missions.map((m, idx) => (
                <div
                  key={m.key}
                  className="grid grid-cols-1 items-center gap-3 rounded-xl border border-white/10 bg-[#0b0b14] p-3 text-xs sm:grid-cols-12"
                >
                  <div className="sm:col-span-4">
                    <p className="font-bold text-white">{m.label}</p>
                    <p className="font-mono text-[10px] text-zinc-400">{m.key}</p>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[10px] text-zinc-400">Target</label>
                    <input
                      type="number"
                      min={1}
                      value={m.target}
                      onChange={(e) => {
                        const next = [...ecoControls.missions];
                        next[idx] = { ...m, target: Number(e.target.value) };
                        setEcoControls({ ...ecoControls, missions: next });
                      }}
                      className="glass-input w-full rounded-lg px-2 py-1 font-mono text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[10px] text-zinc-400">Reward XP</label>
                    <input
                      type="number"
                      min={1}
                      value={m.rewardXp}
                      onChange={(e) => {
                        const next = [...ecoControls.missions];
                        next[idx] = { ...m, rewardXp: Number(e.target.value) };
                        setEcoControls({ ...ecoControls, missions: next });
                      }}
                      className="glass-input w-full rounded-lg px-2 py-1 font-mono text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[10px] text-zinc-400">Coins</label>
                    <input
                      type="number"
                      min={0}
                      value={m.rewardCoins}
                      onChange={(e) => {
                        const next = [...ecoControls.missions];
                        next[idx] = { ...m, rewardCoins: Number(e.target.value) };
                        setEcoControls({ ...ecoControls, missions: next });
                      }}
                      className="glass-input w-full rounded-lg px-2 py-1 font-mono text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2 flex items-center justify-end">
                    <label className="flex items-center gap-1.5 font-semibold text-zinc-200">
                      <input
                        type="checkbox"
                        checked={m.enabled}
                        onChange={(e) => {
                          const next = [...ecoControls.missions];
                          next[idx] = { ...m, enabled: e.target.checked };
                          setEcoControls({ ...ecoControls, missions: next });
                        }}
                        className="h-4 w-4 accent-amber-400"
                      />
                      Active
                    </label>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Competitive Season Management */}
          <div className="glass-panel rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-white">
                  Competitive Season Management ({seasons.length})
                </h2>
                <p className="text-xs text-zinc-400">
                  Start new seasons (automatically archives top 10 Hall of Fame snapshot when closing active seasons).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newSeasonTitle}
                  onChange={(e) => setNewSeasonTitle(e.target.value)}
                  placeholder="Season Title (e.g. Winter Championship)"
                  className="glass-input rounded-xl px-3 py-2 text-xs"
                />
                <button
                  type="button"
                  disabled={busy === 'new-season'}
                  onClick={() =>
                    runAction(
                      'new-season',
                      async (token) => {
                        await apiRequest('/api/admin/seasons', {
                          method: 'POST',
                          token,
                          body: { title: newSeasonTitle.trim() || undefined, closePrevious: true },
                        });
                        setNewSeasonTitle('');
                      },
                      'Started new competitive season and archived previous season.'
                    )
                  }
                  className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50"
                >
                  Start New Season
                </button>
              </div>
            </div>

            <div className="space-y-2">
              {seasons.map((s) => (
                <div
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0b0b14] p-3 text-xs"
                >
                  <div>
                    <p className="font-bold text-white">
                      Season #{s.seasonNumber} · {s.title}
                    </p>
                    <p className="text-[11px] text-zinc-400">
                      Started {new Date(s.startedAt).toLocaleString()}
                      {s.endedAt ? ` · Ended ${new Date(s.endedAt).toLocaleString()}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-mono text-[10px] font-bold uppercase px-2 py-0.5 rounded ${
                        s.status === 'active'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {s.status}
                    </span>
                    {s.status === 'active' ? (
                      <button
                        type="button"
                        onClick={() =>
                          runAction(
                            `season-end-${s.id}`,
                            async (token) => {
                              await apiRequest(`/api/admin/seasons/${s.id}`, {
                                method: 'PATCH',
                                token,
                                body: { status: 'ended' },
                              });
                            },
                            `Closed Season #${s.seasonNumber} with Hall of Fame snapshot.`
                          )
                        }
                        className="glass-btn-secondary rounded-lg px-2.5 py-1 text-[11px] text-rose-300"
                      >
                        Close Season
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          runAction(
                            `season-act-${s.id}`,
                            async (token) => {
                              await apiRequest(`/api/admin/seasons/${s.id}`, {
                                method: 'PATCH',
                                token,
                                body: { status: 'active' },
                              });
                            },
                            `Re-activated Season #${s.seasonNumber}.`
                          )
                        }
                        className="glass-btn-secondary rounded-lg px-2.5 py-1 text-[11px] text-emerald-300"
                      >
                        Activate
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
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
