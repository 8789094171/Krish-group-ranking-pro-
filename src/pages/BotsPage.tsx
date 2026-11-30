import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  FlaskConical,
  KeyRound,
  Layers,
  LogIn,
  Megaphone,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCw,
  Save,
  ScrollText,
  Send,
  Settings,
  ShieldCheck,
  Square,
  Star,
  Terminal,
  Trash2,
  Trophy,
  Users,
  Wrench,
  XCircle,
} from 'lucide-react';
import { BotCommandAndTagPanel } from '../components/BotCommandAndTagPanel';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type {
  CloneActivationResult,
  CloneDiagnosticsResult,
  CloneEnabledModulesConfig,
  CloneLogRecord,
  ConnectedBotDetailResponse,
  ConnectedBotRecord,
} from '../types/api';

interface BotsPageProps {
  viewMode?: 'manager' | 'clones';
  onNavigateAuth: () => void;
  onSelectGroup: (groupId: number) => void;
}

type DetailTab = 'destinations' | 'ranking' | 'tests' | 'logs' | 'broadcast' | 'settings';

const DEFAULT_MODULES: CloneEnabledModulesConfig = {
  ranking: true,
  groupManagement: true,
  broadcast: true,
  music: true,
  rewards: true,
  analytics: true,
};

const MODULE_LABELS: Array<{ key: keyof CloneEnabledModulesConfig; label: string; desc: string }> = [
  { key: 'ranking', label: 'Ranking & Leaderboard', desc: '/rank, /leaderboard, /top' },
  { key: 'groupManagement', label: 'Group Management', desc: 'Welcome, moderation, rules' },
  { key: 'broadcast', label: 'Isolated Broadcast', desc: 'Clone-scoped group/channel casts' },
  { key: 'music', label: 'Music Commands', desc: 'Voice chat commands (when worker ready)' },
  { key: 'analytics', label: 'Reports & Analytics', desc: 'Stats, exports, growth reports' },
  { key: 'rewards', label: 'XP & Achievements', desc: 'Trophies, badges, streaks' },
];

function getRuntimeStatusStyle(bot: ConnectedBotRecord): { label: string; className: string } {
  if (bot.isActive && bot.runtimeStatus === 'active') {
    const modeLabel = bot.runtimeMode === 'webhook' ? 'WEBHOOK' : 'POLLING';
    return {
      label: `ACTIVE · ${modeLabel}`,
      className: 'text-emerald-700',
    };
  }
  if (bot.runtimeStatus === 'conflict') {
    return { label: 'CONFLICT (409)', className: 'text-amber-700' };
  }
  if (bot.runtimeStatus === 'starting') {
    return { label: 'STARTING', className: 'text-amber-700' };
  }
  if (bot.runtimeStatus === 'error' || bot.healthStatus === 'error') {
    return { label: 'ERROR', className: 'text-red-700' };
  }
  if (bot.runtimeStatus === 'stopped') {
    return { label: 'STOPPED', className: 'text-neutral-500' };
  }
  return { label: bot.healthStatus.toUpperCase(), className: 'text-neutral-600' };
}

export const BotsPage: React.FC<BotsPageProps> = ({
  viewMode = 'manager',
  onNavigateAuth,
  onSelectGroup,
}) => {
  const { user, loading: authLoading, getIdToken } = useAuth();
  const [bots, setBots] = useState<ConnectedBotRecord[]>([]);
  const [selectedBotId, setSelectedBotId] = useState<number | null>(null);
  const [detail, setDetail] = useState<ConnectedBotDetailResponse | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>('destinations');

  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Connect Bot form + real 9-step activation report
  const [botToken, setBotToken] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [preferredMode, setPreferredMode] = useState<'auto' | 'polling' | 'webhook'>('auto');
  const [lastActivation, setLastActivation] = useState<{
    botName: string;
    result: CloneActivationResult;
  } | null>(null);

  // Real 9-point diagnostics + logs
  const [diagnostics, setDiagnostics] = useState<CloneDiagnosticsResult | null>(null);
  const [logs, setLogs] = useState<CloneLogRecord[]>([]);

  // Settings form
  const [setDisplayNameInput, setSetDisplayNameInput] = useState('');
  const [welcomeMsg, setWelcomeMsg] = useState('');
  const [broadcastFooter, setBroadcastFooter] = useState('');
  const [rateLimitPerSec, setRateLimitPerSec] = useState(12);
  const [autoSyncCommands, setAutoSyncCommands] = useState(true);
  const [allowGroupBroadcast, setAllowGroupBroadcast] = useState(true);
  const [allowChannelBroadcast, setAllowChannelBroadcast] = useState(true);
  const [maintenanceEnabled, setMaintenanceEnabled] = useState(false);
  const [maintenanceMessage, setMaintenanceMessage] = useState('');
  const [enabledModules, setEnabledModules] = useState<CloneEnabledModulesConfig>(DEFAULT_MODULES);
  const [cloneAdminsText, setCloneAdminsText] = useState('');

  // Bot Broadcast form
  const [bcTarget, setBcTarget] = useState<'group' | 'channel'>('group');
  const [bcText, setBcText] = useState('');
  const [bcBtnText, setBcBtnText] = useState('');
  const [bcBtnUrl, setBcBtnUrl] = useState('');
  const [bcPin, setBcPin] = useState(false);
  const [bcDryRun, setBcDryRun] = useState(true);
  const [bcResult, setBcResult] = useState<{
    jobId: number;
    totalRecipients: number;
    sentCount: number;
    failedCount: number;
    dryRun: boolean;
    results: Array<{
      title: string;
      chatId: string;
      status: string;
      messageId?: number;
      error?: string;
    }>;
  } | null>(null);

  const loadBots = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ bots: ConnectedBotRecord[] }>('/api/bots', { token });
      const list = res.bots || [];
      setBots(list);
      setSelectedBotId((prev) => {
        if (prev && list.some((b) => b.id === prev)) return prev;
        const active = list.find((b) => b.isSelectedActive) || list[0];
        return active ? active.id : null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load connected bots.');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  const loadBotDetail = useCallback(
    async (id: number) => {
      if (!user) return;
      setDetailLoading(true);
      try {
        const token = await getIdToken();
        const res = await apiRequest<ConnectedBotDetailResponse>(`/api/bots/${id}`, { token });
        setDetail(res);
        setLogs(res.logs || []);
        setSetDisplayNameInput(res.bot.displayName);
        setWelcomeMsg(res.settings.welcomeMessage || '');
        setBroadcastFooter(res.settings.broadcastFooter || '');
        setRateLimitPerSec(res.settings.rateLimitPerSec || 12);
        setAutoSyncCommands(res.settings.autoSyncCommands);
        setAllowGroupBroadcast(res.settings.allowGroupBroadcast);
        setAllowChannelBroadcast(res.settings.allowChannelBroadcast);
        setMaintenanceEnabled(Boolean(res.settings.maintenanceEnabled));
        setMaintenanceMessage(res.settings.maintenanceMessage || '');
        setEnabledModules(res.settings.enabledModules || DEFAULT_MODULES);
        setCloneAdminsText((res.settings.cloneAdminTelegramIds || []).join(', '));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load bot details.');
      } finally {
        setDetailLoading(false);
      }
    },
    [user, getIdToken]
  );

  useEffect(() => {
    if (user) loadBots();
  }, [user, loadBots]);

  useEffect(() => {
    if (selectedBotId) {
      loadBotDetail(selectedBotId);
      setBcResult(null);
      setDiagnostics(null);
    } else {
      setDetail(null);
      setLogs([]);
    }
  }, [selectedBotId, loadBotDetail]);

  if (authLoading) {
    return <div className="h-48 animate-pulse rounded-xl border border-neutral-200 bg-white" />;
  }

  if (!user) {
    return (
      <div className="space-y-6">
        <BotCommandAndTagPanel />
        <div className="mx-auto max-w-xl rounded-2xl border border-white/10 bg-[#09090c] p-8 text-center text-white shadow-xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-red-500/40 bg-red-600/15 text-red-500">
            <Bot className="h-6 w-6" />
          </div>
          <h1 className="mt-4 font-display text-xl font-bold text-white">
            Real Auto Clone Network
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-neutral-300">
            Sign in to manage Member Tag tasks, register and auto-activate your own @BotFather Telegram bots on the shared KRISH GROUP RANKING PRO Central Bot Engine with isolated data, automatic command syncing, and live Telegram verification.
          </p>
          <button
            type="button"
            onClick={onNavigateAuth}
            className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-red-700"
          >
            <LogIn className="h-3.5 w-3.5" /> Sign In to Bot &amp; Clone Manager
          </button>
        </div>
      </div>
    );
  }

  const handleConnectBot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!botToken.trim()) return;
    setBusy('connect');
    setError(null);
    setNotice(null);
    setLastActivation(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{
        ok: boolean;
        bot: ConnectedBotRecord;
        activation: CloneActivationResult;
      }>('/api/bots/connect', {
        method: 'POST',
        token,
        body: {
          botToken: botToken.trim(),
          displayName: displayName.trim() || undefined,
          preferredMode,
        },
      });
      setBotToken('');
      setDisplayName('');
      setLastActivation({
        botName: res.bot.username ? `@${res.bot.username}` : res.bot.displayName,
        result: res.activation,
      });
      if (res.activation.active) {
        const activeMode = (res.activation.mode || res.activation.runtimeMode || 'polling').toUpperCase();
        setNotice(
          `Clone ${res.bot.displayName}${res.bot.username ? ` (@${res.bot.username})` : ''} activated and confirmed live via ${activeMode}.`
        );
      } else {
        setError(
          `Clone saved, but NOT marked Active: ${res.activation.error || 'Telegram connection verification failed.'}`
        );
      }
      await loadBots();
      setSelectedBotId(res.bot.id);
      await loadBotDetail(res.bot.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify and activate clone bot.');
    } finally {
      setBusy(null);
    }
  };

  const handleRuntimeAction = async (
    botId: number,
    action: 'start' | 'stop' | 'restart' | 'sync-commands' | 'sync-features',
    label: string
  ) => {
    setBusy(`${action}:${botId}`);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<Record<string, unknown>>(`/api/bots/${botId}/${action}`, {
        method: 'POST',
        token,
        body: action === 'start' ? { mode: preferredMode } : undefined,
      });
      if ((action === 'start' || action === 'restart') && Array.isArray(res.steps)) {
        const rawAct = res as unknown as CloneActivationResult;
        const isActiveNow = Boolean(rawAct.active ?? (rawAct.ok && rawAct.runtimeStatus === 'active'));
        const resolvedMode = (rawAct.mode || rawAct.runtimeMode || 'polling').toUpperCase();
        const normalizedAct: CloneActivationResult = {
          ...rawAct,
          active: isActiveNow,
          mode: rawAct.mode || (rawAct.runtimeMode === 'webhook' ? 'webhook' : 'polling'),
        };
        setLastActivation({
          botName:
            detail?.bot.username
              ? `@${detail.bot.username}`
              : detail?.bot.displayName || `Bot #${botId}`,
          result: normalizedAct,
        });
        if (isActiveNow) {
          setNotice(`${label} succeeded — live via ${resolvedMode}.`);
        } else {
          setError(`${label} did not confirm Active state: ${rawAct.error || 'Check activation steps.'}`);
        }
      } else {
        const syncedCount = typeof res.commandCount === 'number' ? ` (${res.commandCount} commands)` : '';
        const ver = typeof res.featureVersion === 'string' ? ` · Engine v${res.featureVersion}` : '';
        setNotice(`${label} completed${syncedCount}${ver}.`);
      }
      await loadBots();
      await loadBotDetail(botId);
    } catch (err) {
      setError(err instanceof Error ? err.message : `${label} failed.`);
    } finally {
      setBusy(null);
    }
  };

  const handleSyncAllClones = async () => {
    setBusy('sync-all');
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{
        ok: boolean;
        version: string;
        total: number;
        succeeded: number;
        failed: number;
        results: Array<{ botId: number; username: string | null; ok: boolean; error?: string }>;
      }>('/api/bots/sync-all-features', { method: 'POST', token });
      if (res.failed > 0) {
        const failedNames = res.results
          .filter((r) => !r.ok)
          .map((r) => `${r.username ? `@${r.username}` : `#${r.botId}`} (${r.error || 'failed'})`)
          .join('; ');
        setError(
          `Synced ${res.succeeded}/${res.total} clones to v${res.version}. Failed (${res.failed}): ${failedNames}`
        );
      } else {
        setNotice(
          `Synchronized ${res.succeeded}/${res.total} clone bot${res.total === 1 ? '' : 's'} to Central Engine v${res.version}.`
        );
      }
      await loadBots();
      if (selectedBotId) await loadBotDetail(selectedBotId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sync all clones.');
    } finally {
      setBusy(null);
    }
  };

  const handleRunDiagnostics = async (botId: number) => {
    setBusy(`test:${botId}`);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<CloneDiagnosticsResult>(`/api/bots/${botId}/test`, {
        method: 'POST',
        token,
      });
      setDiagnostics(res);
      setDetailTab('tests');
      if (res.allPassed) {
        setNotice(`All ${res.passedCount}/${res.totalChecks} real clone verification checks passed.`);
      } else {
        setError(
          `${res.passedCount}/${res.totalChecks} checks passed — inspect the failed checks in the Tests & Runtime tab.`
        );
      }
      await loadBotDetail(botId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Clone verification test failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleRefreshLogs = async (botId: number) => {
    setBusy(`logs:${botId}`);
    setError(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ ok: boolean; logs: CloneLogRecord[] }>(
        `/api/bots/${botId}/logs?limit=60`,
        { token }
      );
      setLogs(res.logs || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load clone logs.');
    } finally {
      setBusy(null);
    }
  };

  const handleActivateSelection = async (botId: number) => {
    setBusy(`activate:${botId}`);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ ok: boolean; bot: ConnectedBotRecord }>(
        `/api/bots/${botId}/activate`,
        { method: 'POST', token }
      );
      setNotice(`Default selected clone switched to ${res.bot.displayName}.`);
      await loadBots();
      if (selectedBotId === botId) await loadBotDetail(botId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch selected clone.');
    } finally {
      setBusy(null);
    }
  };

  const handleHealthCheck = async (botId: number) => {
    setBusy(`health:${botId}`);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{
        ok: boolean;
        bot: ConnectedBotRecord;
        webhook: { url: string | null; pendingUpdateCount: number; lastErrorMessage: string | null };
      }>(`/api/bots/${botId}/health`, { method: 'POST', token });
      setNotice(
        `Telegram getMe confirmed: ${res.bot.healthStatus.toUpperCase()} · Pending updates: ${res.webhook.pendingUpdateCount}${res.webhook.url ? ` · Webhook set` : ' · Polling ready'}.`
      );
      await loadBots();
      await loadBotDetail(botId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection check failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleSyncDestinations = async (botId: number) => {
    setBusy('sync-dest');
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{
        ok: boolean;
        checkedGroups: number;
        syncedGroups: number;
        checkedChannels: number;
        syncedChannels: number;
      }>(`/api/bots/${botId}/sync-destinations`, { method: 'POST', token });
      setNotice(
        `Live permission sync complete: ${res.syncedGroups}/${res.checkedGroups} groups and ${res.syncedChannels}/${res.checkedChannels} channels authorized for this clone.`
      );
      await loadBots();
      await loadBotDetail(botId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Destination sync failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBotId) return;
    setBusy('save-settings');
    setError(null);
    setNotice(null);
    try {
      const parsedAdminIds = cloneAdminsText
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter((s) => /^\d{5,20}$/.test(s));

      const token = await getIdToken();
      await apiRequest(`/api/bots/${selectedBotId}/settings`, {
        method: 'PATCH',
        token,
        body: {
          displayName: setDisplayNameInput.trim(),
          welcomeMessage: welcomeMsg,
          broadcastFooter,
          rateLimitPerSec,
          autoSyncCommands,
          allowGroupBroadcast,
          allowChannelBroadcast,
          maintenanceEnabled,
          maintenanceMessage,
          enabledModules,
          cloneAdminTelegramIds: parsedAdminIds,
        },
      });
      setNotice('Independent clone settings saved and applied to the Central Bot Engine.');
      await loadBots();
      await loadBotDetail(selectedBotId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save clone settings.');
    } finally {
      setBusy(null);
    }
  };

  const handleBotBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBotId || !bcText.trim()) return;
    setBusy('bot-broadcast');
    setError(null);
    setNotice(null);
    setBcResult(null);
    try {
      const token = await getIdToken();
      const inlineButtons =
        bcBtnText.trim() && bcBtnUrl.trim()
          ? [[{ text: bcBtnText.trim(), url: bcBtnUrl.trim() }]]
          : undefined;
      const res = await apiRequest<{
        ok: boolean;
        jobId: number;
        totalRecipients: number;
        sentCount: number;
        failedCount: number;
        dryRun: boolean;
        results: Array<{
          title: string;
          chatId: string;
          status: string;
          messageId?: number;
          error?: string;
        }>;
      }>(`/api/bots/${selectedBotId}/broadcast`, {
        method: 'POST',
        token,
        body: {
          targetType: bcTarget,
          text: bcText.trim(),
          inlineButtons,
          pinMessage: bcPin,
          dryRun: bcDryRun,
        },
      });
      setBcResult(res);
      setNotice(
        res.dryRun
          ? `Dry Run #${res.jobId} validated ${res.sentCount}/${res.totalRecipients} destinations.`
          : `Live Clone Broadcast #${res.jobId} finished: ${res.sentCount} sent, ${res.failedCount} failed.`
      );
      await loadBots();
      await loadBotDetail(selectedBotId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Clone broadcast failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleRemoveBot = async (bot: ConnectedBotRecord) => {
    setBusy(`remove:${bot.id}`);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/bots/${bot.id}`, { method: 'DELETE', token });
      setNotice(
        `Stopped runtime, cleared Telegram webhook, and permanently deleted ${bot.displayName} and its encrypted token.`
      );
      setLastActivation(null);
      setDiagnostics(null);
      await loadBots();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete clone bot.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Main Telegram Bot Live Health, Command Registry & Member Tag Controls */}
      <BotCommandAndTagPanel />

      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-white/10 bg-[#09090c] p-5 text-white shadow-lg">
        <div>
          <p className="font-mono text-xs font-bold tracking-wider text-red-500 uppercase">
            {viewMode === 'clones'
              ? 'Real Auto Clone Network · Isolated Clones'
              : 'Multi-Bot Manager · Central Bot Engine'}
          </p>
          <h1 className="mt-1 font-display text-2xl font-bold text-white">
            {viewMode === 'clones' ? 'Clone Bot Network' : 'Bot & Clone Manager'}
          </h1>
          <p className="mt-1 text-xs text-neutral-400">
            {viewMode === 'clones'
              ? 'Deploy, start, stop, monitor, and configure independent Telegram Clone Bots with full command parity and isolated per-clone logs.'
              : 'Register @BotFather bots to automatically inherit the full KRISH GROUP RANKING PRO engine with real polling/webhook runtimes, isolated data, and live Telegram verification.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleSyncAllClones}
            disabled={busy === 'sync-all' || bots.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-red-700 disabled:opacity-50"
          >
            <Layers className={`h-3.5 w-3.5 ${busy === 'sync-all' ? 'animate-spin' : ''}`} />
            Sync All Clones
          </button>
          <button
            type="button"
            onClick={loadBots}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/15"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-500/45 bg-[#190a0c] px-4 py-3 text-xs text-red-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-[#081711] px-4 py-3 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{notice}</span>
        </div>
      )}

      {/* Real 9-Step Auto-Activation Report */}
      {lastActivation && (
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 pb-3">
            <div className="flex items-center gap-2">
              {lastActivation.result.active ? (
                <CheckCircle2 className="h-4.5 w-4.5 text-emerald-600" />
              ) : (
                <XCircle className="h-4.5 w-4.5 text-red-600" />
              )}
              <h2 className="font-display text-sm font-bold text-neutral-900">
                Automatic Activation Report — {lastActivation.botName} (
                {lastActivation.result.active
                  ? `ACTIVE · ${(lastActivation.result.mode || lastActivation.result.runtimeMode || 'polling').toUpperCase()}`
                  : 'NOT ACTIVE'}
                )
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setLastActivation(null)}
              className="text-xs font-semibold text-neutral-500 hover:text-neutral-900"
            >
              Dismiss
            </button>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {lastActivation.result.steps.map((s, idx) => {
              const passed = s.status === 'passed';
              return (
                <div
                  key={`${s.step}-${idx}`}
                  className={`rounded-lg border p-2.5 text-xs ${
                    passed
                      ? 'border-emerald-200/80 bg-emerald-50/40'
                      : 'border-red-200 bg-red-50/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-neutral-900">
                      {idx + 1}. {s.label}
                    </span>
                    <span
                      className={`font-mono text-[10px] font-bold uppercase ${
                        passed ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {s.status}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-neutral-600">{s.detail}</p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Connect & Auto-Activate Clone Card + Guide */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <form
          onSubmit={handleConnectBot}
          className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5 lg:col-span-2"
        >
          <div className="flex items-center gap-2">
            <Plus className="h-4.5 w-4.5 text-red-600" />
            <h2 className="font-display text-base font-bold text-neutral-900">
              Create &amp; Auto-Activate Clone Bot
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-3">
              <label className="mb-1 block text-xs font-semibold text-neutral-700">
                Telegram Bot API Token (from @BotFather)
              </label>
              <input
                type="password"
                autoComplete="off"
                value={botToken}
                onChange={(e) => setBotToken(e.target.value)}
                placeholder="123456789:ABCdefGHIjklMNOpqrSTUvwxYZ..."
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-xs text-neutral-900 focus:border-red-600 focus:outline-none"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-700">
                Clone Display Label (Optional)
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Community Rank Bot"
                maxLength={80}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 focus:border-red-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-700">
                Runtime Transport
              </label>
              <select
                value={preferredMode}
                onChange={(e) => setPreferredMode(e.target.value as 'auto' | 'polling' | 'webhook')}
                className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 focus:border-red-600 focus:outline-none"
              >
                <option value="auto">Auto (Webhook if public HTTPS, else Polling)</option>
                <option value="polling">Conflict-Safe Polling Worker</option>
                <option value="webhook">Dedicated Webhook (Public HTTPS only)</option>
              </select>
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                disabled={busy === 'connect' || !botToken.trim()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                <KeyRound className="h-3.5 w-3.5" />
                {busy === 'connect' ? 'Running 9-Step Activation…' : 'Verify & Auto-Activate'}
              </button>
            </div>
          </div>

          <p className="text-[11px] text-neutral-500">
            Runs 9 live steps: validate token via <code className="font-mono">getMe</code>, encrypt server-side (AES-256-GCM), initialize shared engine handlers, register <code className="font-mono">setMyCommands</code>, configure polling or verified webhook, verify <code className="font-mono">/start</code>, and only mark <strong>Active</strong> after Telegram confirms connection.
          </p>
        </form>

        <div className="space-y-3 rounded-xl border border-red-200/80 bg-red-50/40 p-5">
          <div className="flex items-center gap-2 text-red-700">
            <ShieldCheck className="h-4.5 w-4.5" />
            <h3 className="font-display text-sm font-bold">Central Bot Engine Architecture</h3>
          </div>
          <ol className="list-decimal space-y-1.5 pl-4 text-xs text-neutral-700">
            <li>
              Create a bot in <strong className="font-semibold text-neutral-900">@BotFather</strong> with{' '}
              <code className="rounded bg-white px-1 font-mono text-[11px]">/newbot</code> and paste its token here.
            </li>
            <li>
              Every clone executes the exact same maintained command engine as the Main Bot with isolated identity, users, groups, settings, and logs.
            </li>
            <li>
              Open your clone on Telegram and send <code className="rounded bg-white px-1 font-mono text-[11px]">/start</code> or add it as group Administrator.
            </li>
          </ol>
          <p className="border-t border-red-200/70 pt-2.5 text-[11px] text-neutral-600">
            <strong>Zero Token Exposure:</strong> Raw tokens are encrypted at rest and never returned to browsers, logs, or other users.
          </p>
        </div>
      </div>

      {/* Connected Clones List + Selected Clone Workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Left List */}
        <div className="space-y-3 rounded-xl border border-neutral-200 bg-white p-5">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-neutral-900">
              Registered Clones ({bots.length})
            </h2>
            <span className="font-mono text-[11px] text-neutral-400">ISOLATED</span>
          </div>

          {bots.length === 0 ? (
            <div className="rounded-lg border border-dashed border-neutral-300 p-6 text-center text-xs text-neutral-500">
              No clone bots connected yet. Paste a @BotFather token above to launch your first real clone bot.
            </div>
          ) : (
            <div className="space-y-2.5">
              {bots.map((b) => {
                const selected = b.id === selectedBotId;
                const statusBadge = getRuntimeStatusStyle(b);
                return (
                  <div
                    key={b.id}
                    onClick={() => setSelectedBotId(b.id)}
                    className={`cursor-pointer rounded-xl border p-3.5 transition-colors ${
                      selected
                        ? 'border-red-600 bg-red-50/40'
                        : 'border-neutral-200 bg-white hover:border-neutral-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-neutral-900">
                          {b.displayName}
                        </p>
                        <p className="truncate font-mono text-[11px] text-neutral-500">
                          {b.username ? `@${b.username}` : `ID ${b.telegramBotId}`} · v{b.featureVersion}
                        </p>
                      </div>
                      <span className={`shrink-0 font-mono text-[10px] font-bold uppercase ${statusBadge.className}`}>
                        {statusBadge.label}
                      </span>
                    </div>

                    {b.lastError && (
                      <p className="mt-1.5 truncate font-mono text-[10px] text-red-600" title={b.lastError}>
                        {b.lastError}
                      </p>
                    )}

                    <div className="mt-2.5 flex items-center justify-between text-[11px] text-neutral-500 tabular-nums">
                      <span>
                        {b.groupsCount} grp · {b.usersCount} usr · {b.totalCommandsProcessed} cmds
                      </span>
                      {b.isSelectedActive ? (
                        <span className="inline-flex items-center gap-1 font-bold text-red-600">
                          <Star className="h-3 w-3 fill-red-600" /> DEFAULT
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleActivateSelection(b.id);
                          }}
                          disabled={busy === `activate:${b.id}`}
                          className="font-semibold text-neutral-700 hover:text-red-600"
                        >
                          Set Default
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Detail Workspace */}
        <div className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5 lg:col-span-2">
          {!selectedBotId || !detail ? (
            <div className="flex h-64 flex-col items-center justify-center text-center text-xs text-neutral-500">
              <Bot className="mb-2 h-8 w-8 text-neutral-300" />
              {detailLoading
                ? 'Loading clone runtime profile…'
                : 'Select a clone bot from the list to manage its runtime, sync features, inspect logs, run tests, or configure isolated settings.'}
            </div>
          ) : (
            <>
              {/* Clone Header + Live Status */}
              <div className="space-y-3 border-b border-neutral-200 pb-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-display text-lg font-bold text-neutral-900">
                        {detail.bot.displayName}
                      </h2>
                      <span className="font-mono text-xs text-neutral-500">
                        {detail.bot.username
                          ? `@${detail.bot.username}`
                          : `ID ${detail.bot.telegramBotId}`}
                      </span>
                      <span
                        className={`font-mono text-[11px] font-bold uppercase ${
                          getRuntimeStatusStyle(detail.bot).className
                        }`}
                      >
                        {getRuntimeStatusStyle(detail.bot).label}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-neutral-500 tabular-nums">
                      Engine v{detail.bot.featureVersion} · Updates: {detail.bot.totalUpdatesProcessed} · Commands: {detail.bot.totalCommandsProcessed} · Users: {detail.bot.usersCount} · Fingerprint: {detail.bot.tokenFingerprint}
                    </p>
                    {detail.bot.lastError && (
                      <p className="mt-1 font-mono text-[11px] text-red-600">
                        Last Error: {detail.bot.lastError}
                      </p>
                    )}
                  </div>
                </div>

                {/* Real Runtime Control Bar */}
                <div className="flex flex-wrap gap-2">
                  {detail.bot.isActive && detail.bot.runtimeStatus === 'active' ? (
                    <button
                      type="button"
                      disabled={busy === `stop:${detail.bot.id}`}
                      onClick={() => handleRuntimeAction(detail.bot.id, 'stop', 'Stop Clone')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
                    >
                      <Square className="h-3.5 w-3.5 text-red-600" />
                      Stop Clone
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy === `start:${detail.bot.id}`}
                      onClick={() => handleRuntimeAction(detail.bot.id, 'start', 'Start Clone')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5" />
                      {busy === `start:${detail.bot.id}` ? 'Starting…' : 'Start Clone'}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={busy === `restart:${detail.bot.id}`}
                    onClick={() => handleRuntimeAction(detail.bot.id, 'restart', 'Restart Clone')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
                  >
                    <RotateCw
                      className={`h-3.5 w-3.5 text-red-600 ${
                        busy === `restart:${detail.bot.id}` ? 'animate-spin' : ''
                      }`}
                    />
                    Restart
                  </button>

                  <button
                    type="button"
                    disabled={busy === `sync-commands:${detail.bot.id}`}
                    onClick={() =>
                      handleRuntimeAction(detail.bot.id, 'sync-commands', 'Sync Commands')
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
                  >
                    <Terminal className="h-3.5 w-3.5 text-red-600" />
                    Sync Commands
                  </button>

                  <button
                    type="button"
                    disabled={busy === `sync-features:${detail.bot.id}`}
                    onClick={() =>
                      handleRuntimeAction(detail.bot.id, 'sync-features', 'Sync Features')
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
                  >
                    <Layers className="h-3.5 w-3.5 text-red-600" />
                    Sync Features
                  </button>

                  <button
                    type="button"
                    disabled={busy === `health:${detail.bot.id}`}
                    onClick={() => handleHealthCheck(detail.bot.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
                  >
                    <Activity className="h-3.5 w-3.5 text-red-600" />
                    Check Connection
                  </button>

                  <button
                    type="button"
                    disabled={busy === `test:${detail.bot.id}`}
                    onClick={() => handleRunDiagnostics(detail.bot.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                  >
                    <FlaskConical className="h-3.5 w-3.5" />
                    {busy === `test:${detail.bot.id}` ? 'Testing…' : 'Run Real Test'}
                  </button>

                  <button
                    type="button"
                    disabled={busy === `remove:${detail.bot.id}`}
                    onClick={() => handleRemoveBot(detail.bot)}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                    title="Stop runtime and permanently delete clone bot"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </button>
                </div>
              </div>

              {/* Tabs */}
              <div className="flex flex-wrap gap-1 rounded-lg bg-neutral-100 p-1">
                {(
                  [
                    {
                      id: 'destinations',
                      label: `Destinations (${detail.groups.length + detail.channels.length})`,
                      icon: Users,
                    },
                    { id: 'tests', label: 'Tests & Runtime', icon: FlaskConical },
                    { id: 'logs', label: `Logs (${logs.length})`, icon: ScrollText },
                    { id: 'ranking', label: `Ranking (${detail.groups.length})`, icon: Trophy },
                    { id: 'broadcast', label: 'Broadcast', icon: Megaphone },
                    { id: 'settings', label: 'Settings', icon: Settings },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setDetailTab(t.id)}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold ${
                        detailTab === t.id
                          ? 'bg-red-600 text-white'
                          : 'text-neutral-600 hover:text-neutral-900'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {/* Tab: Destinations */}
              {detailTab === 'destinations' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-neutral-500">
                      Only groups and channels explicitly authorized for this clone bot appear here.
                    </p>
                    <button
                      type="button"
                      disabled={busy === 'sync-dest'}
                      onClick={() => handleSyncDestinations(detail.bot.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${busy === 'sync-dest' ? 'animate-spin' : ''}`}
                      />
                      Sync Destinations
                    </button>
                  </div>

                  <div>
                    <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold tracking-wide text-neutral-700 uppercase">
                      <Users className="h-3.5 w-3.5 text-red-600" /> Authorized Groups (
                      {detail.groups.length})
                    </h3>
                    {detail.groups.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-neutral-300 p-4 text-xs text-neutral-500">
                        No verified groups linked to this clone yet. Add @
                        {detail.bot.username || 'your clone bot'} to a group as Administrator, run any command, or click <strong>Sync Destinations</strong>.
                      </p>
                    ) : (
                      <div className="divide-y divide-neutral-100 rounded-lg border border-neutral-200">
                        {detail.groups.map((g) => (
                          <div
                            key={g.linkId}
                            className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                          >
                            <button
                              type="button"
                              onClick={() => onSelectGroup(g.groupId)}
                              className="font-semibold text-neutral-900 hover:text-red-600"
                            >
                              {g.title}
                            </button>
                            <div className="flex items-center gap-3 font-mono text-[11px] text-neutral-500 tabular-nums">
                              <span>{g.memberCount.toLocaleString()} members</span>
                              <span className="font-bold text-neutral-800 uppercase">
                                {g.botStatus}
                              </span>
                              <span>Pin: {g.canPinMessages ? 'Yes' : 'No'}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold tracking-wide text-neutral-700 uppercase">
                      <Radio className="h-3.5 w-3.5 text-red-600" /> Authorized Channels (
                      {detail.channels.length})
                    </h3>
                    {detail.channels.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-neutral-300 p-4 text-xs text-neutral-500">
                        No verified channels linked to this clone yet. Promote the bot to Channel Admin with Post Messages permission and click <strong>Sync Destinations</strong>.
                      </p>
                    ) : (
                      <div className="divide-y divide-neutral-100 rounded-lg border border-neutral-200">
                        {detail.channels.map((c) => (
                          <div
                            key={c.linkId}
                            className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                          >
                            <span className="font-semibold text-neutral-900">{c.title}</span>
                            <div className="flex items-center gap-3 font-mono text-[11px] text-neutral-500 tabular-nums">
                              <span>{c.memberCount.toLocaleString()} subs</span>
                              <span
                                className={
                                  c.canPostMessages ? 'font-bold text-emerald-700' : 'text-red-600'
                                }
                              >
                                {c.canPostMessages ? 'POST READY' : 'NO POST RIGHT'}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Tab: Real 9-Point Tests & Runtime Telemetry */}
              {detailTab === 'tests' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-lg border border-neutral-200 p-3">
                      <p className="text-[11px] font-semibold text-neutral-500">Transport Mode</p>
                      <p className="mt-1 font-mono text-sm font-bold text-neutral-900 uppercase">
                        {detail.bot.runtimeMode}
                      </p>
                    </div>
                    <div className="rounded-lg border border-neutral-200 p-3">
                      <p className="text-[11px] font-semibold text-neutral-500">Live Poller</p>
                      <p className="mt-1 font-mono text-sm font-bold text-neutral-900">
                        {detail.bot.runtimeMode === 'webhook'
                          ? 'Webhook Push'
                          : detail.liveRuntime?.pollerRunning
                            ? 'Running'
                            : 'Inactive'}
                      </p>
                    </div>
                    <div className="rounded-lg border border-neutral-200 p-3">
                      <p className="text-[11px] font-semibold text-neutral-500">Commands Synced</p>
                      <p className="mt-1 font-mono text-xs font-bold text-neutral-900">
                        {detail.bot.commandsSyncedAt
                          ? new Date(detail.bot.commandsSyncedAt).toLocaleTimeString()
                          : 'Not yet'}
                      </p>
                    </div>
                    <div className="rounded-lg border border-neutral-200 p-3">
                      <p className="text-[11px] font-semibold text-neutral-500">/start Verified</p>
                      <p className="mt-1 font-mono text-xs font-bold text-neutral-900">
                        {detail.bot.startVerifiedAt
                          ? new Date(detail.bot.startVerifiedAt).toLocaleTimeString()
                          : 'Pending'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-4 py-3">
                    <div className="text-xs text-neutral-700">
                      <strong className="font-semibold text-neutral-900">
                        9-Point Real Clone Verification Suite
                      </strong>
                      <p className="text-[11px] text-neutral-500">
                        Executes live Telegram getMe, getMyCommands, getWebhookInfo, and real Central Bot Engine dispatch checks for /start, /help, group command handling, admin permissions, broadcast isolation, and feature version sync.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busy === `test:${detail.bot.id}`}
                      onClick={() => handleRunDiagnostics(detail.bot.id)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      <FlaskConical className="h-3.5 w-3.5" />
                      {busy === `test:${detail.bot.id}` ? 'Running Checks…' : 'Run Real Test Now'}
                    </button>
                  </div>

                  {diagnostics ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-neutral-900">
                          Result: {diagnostics.passedCount}/{diagnostics.totalChecks} Passed
                        </span>
                        <span className="font-mono text-[11px] text-neutral-500">
                          {new Date(diagnostics.checkedAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <div className="divide-y divide-neutral-100 rounded-lg border border-neutral-200">
                        {diagnostics.checks.map((c) => (
                          <div
                            key={c.key}
                            className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold text-neutral-900">{c.name}</p>
                              <p className="mt-0.5 text-[11px] text-neutral-600">{c.detail}</p>
                            </div>
                            <span
                              className={`shrink-0 font-mono text-[10px] font-bold uppercase ${
                                c.status === 'passed'
                                  ? 'text-emerald-700'
                                  : c.status === 'warning'
                                    ? 'text-amber-700'
                                    : 'text-red-700'
                              }`}
                            >
                              {c.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className="rounded-lg border border-dashed border-neutral-300 p-6 text-center text-xs text-neutral-500">
                      Click <strong>Run Real Test Now</strong> to verify this clone independently against Telegram and the Central Bot Engine.
                    </p>
                  )}
                </div>
              )}

              {/* Tab: Isolated Clone Logs */}
              {detailTab === 'logs' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-neutral-500">
                      Isolated runtime, activation, command, and error logs for this clone bot only (tokens redacted).
                    </p>
                    <button
                      type="button"
                      disabled={busy === `logs:${detail.bot.id}`}
                      onClick={() => handleRefreshLogs(detail.bot.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          busy === `logs:${detail.bot.id}` ? 'animate-spin' : ''
                        }`}
                      />
                      Refresh Logs
                    </button>
                  </div>
                  {logs.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-neutral-300 p-6 text-center text-xs text-neutral-500">
                      No runtime logs recorded for this clone yet.
                    </p>
                  ) : (
                    <div className="max-h-96 divide-y divide-neutral-100 overflow-y-auto rounded-lg border border-neutral-200">
                      {logs.map((l) => (
                        <div key={l.id} className="px-3.5 py-2.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span
                                className={`font-mono text-[10px] font-bold uppercase ${
                                  l.level === 'error'
                                    ? 'text-red-700'
                                    : l.level === 'warn'
                                      ? 'text-amber-700'
                                      : 'text-emerald-700'
                                }`}
                              >
                                {l.level}
                              </span>
                              <span className="font-mono text-[11px] font-semibold text-neutral-800">
                                {l.event}
                              </span>
                            </div>
                            <span className="font-mono text-[10px] text-neutral-400">
                              {new Date(l.createdAt).toLocaleString()}
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] text-neutral-600">{l.message}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Tab: Bot Ranking */}
              {detailTab === 'ranking' && (
                <div>
                  {detail.groups.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-neutral-300 p-6 text-center text-xs text-neutral-500">
                      No groups linked to this clone yet. Add this bot to your groups or run <strong>Sync Destinations</strong> to view clone-specific rankings.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-neutral-200 bg-neutral-50 text-[11px] font-semibold text-neutral-500 uppercase">
                            <th className="px-3 py-2">Bot Rank</th>
                            <th className="px-3 py-2">Group</th>
                            <th className="px-3 py-2 text-right">Global Rank</th>
                            <th className="px-3 py-2 text-right">Members</th>
                            <th className="px-3 py-2 text-right">Verified Score</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-neutral-100 tabular-nums">
                          {detail.groups.map((g, idx) => (
                            <tr key={g.linkId}>
                              <td className="px-3 py-2.5 font-mono font-bold text-red-600">
                                #{idx + 1}
                              </td>
                              <td className="px-3 py-2.5 font-semibold text-neutral-900">
                                <button
                                  type="button"
                                  onClick={() => onSelectGroup(g.groupId)}
                                  className="hover:text-red-600"
                                >
                                  {g.title}
                                </button>
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-neutral-600">
                                {g.allTimeRank ? `#${g.allTimeRank}` : '—'}
                              </td>
                              <td className="px-3 py-2.5 text-right">
                                {g.memberCount.toLocaleString()}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-bold text-neutral-900">
                                {g.allTimeScore.toFixed(1)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* Tab: Isolated Clone Broadcast */}
              {detailTab === 'broadcast' && (
                <form onSubmit={handleBotBroadcast} className="space-y-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-1.5 text-xs font-semibold">
                      <input
                        type="radio"
                        name="bcTarget"
                        checked={bcTarget === 'group'}
                        onChange={() => setBcTarget('group')}
                        className="accent-red-600"
                      />
                      Clone Groups ({detail.groups.length})
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-xs font-semibold">
                      <input
                        type="radio"
                        name="bcTarget"
                        checked={bcTarget === 'channel'}
                        onChange={() => setBcTarget('channel')}
                        className="accent-red-600"
                      />
                      Clone Channels ({detail.channels.length})
                    </label>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-neutral-700">
                      Broadcast Message (HTML supported — isolated to this clone’s chats)
                    </label>
                    <textarea
                      rows={4}
                      value={bcText}
                      onChange={(e) => setBcText(e.target.value)}
                      placeholder="Write your authorized announcement for this clone's verified destinations…"
                      className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 focus:border-red-600 focus:outline-none"
                      required
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <input
                      type="text"
                      value={bcBtnText}
                      onChange={(e) => setBcBtnText(e.target.value)}
                      placeholder="Optional Button Label"
                      className="rounded-lg border border-neutral-300 px-3 py-2 text-xs"
                    />
                    <input
                      type="url"
                      value={bcBtnUrl}
                      onChange={(e) => setBcBtnUrl(e.target.value)}
                      placeholder="https://example.com"
                      className="rounded-lg border border-neutral-300 px-3 py-2 font-mono text-xs"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-5 text-xs">
                    <label className="inline-flex items-center gap-2 font-semibold">
                      <input
                        type="checkbox"
                        checked={bcDryRun}
                        onChange={(e) => setBcDryRun(e.target.checked)}
                        className="accent-red-600"
                      />
                      Dry Run (Validate without sending)
                    </label>
                    <label className="inline-flex items-center gap-2 font-semibold">
                      <input
                        type="checkbox"
                        checked={bcPin}
                        onChange={(e) => setBcPin(e.target.checked)}
                        className="accent-red-600"
                      />
                      Pin Message where permitted
                    </label>
                  </div>

                  <button
                    type="submit"
                    disabled={busy === 'bot-broadcast' || !bcText.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {busy === 'bot-broadcast'
                      ? 'Executing…'
                      : bcDryRun
                        ? 'Run Dry-Run Validation'
                        : `Send Live ${bcTarget === 'group' ? 'Group' : 'Channel'} Broadcast`}
                  </button>

                  {bcResult && (
                    <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-xs">
                      <p className="font-bold text-neutral-900">
                        Job #{bcResult.jobId} · {bcResult.sentCount}/{bcResult.totalRecipients}{' '}
                        {bcResult.dryRun ? 'validated' : 'sent'} · {bcResult.failedCount} failed
                      </p>
                      <div className="mt-2 space-y-1">
                        {bcResult.results.map((r, i) => (
                          <div
                            key={i}
                            className="flex items-center justify-between font-mono text-[11px]"
                          >
                            <span className="truncate text-neutral-800">{r.title}</span>
                            <span
                              className={
                                r.status === 'failed' ? 'text-red-600' : 'text-emerald-700'
                              }
                            >
                              {r.status}
                              {r.error ? `: ${r.error}` : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </form>
              )}

              {/* Tab: Independent Clone Settings */}
              {detailTab === 'settings' && (
                <form onSubmit={handleSaveSettings} className="space-y-5">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-neutral-700">
                        Clone Display Name
                      </label>
                      <input
                        type="text"
                        value={setDisplayNameInput}
                        onChange={(e) => setSetDisplayNameInput(e.target.value)}
                        maxLength={80}
                        className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-neutral-700">
                        Broadcast Rate Limit (messages / sec)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={25}
                        value={rateLimitPerSec}
                        onChange={(e) => setRateLimitPerSec(Number(e.target.value))}
                        className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-xs"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-neutral-700">
                      Custom /start Welcome Message (Independent per Clone)
                    </label>
                    <textarea
                      rows={2}
                      value={welcomeMsg}
                      onChange={(e) => setWelcomeMsg(e.target.value)}
                      placeholder="Leave blank to use default clone welcome message…"
                      className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-neutral-700">
                        Optional Broadcast Footer
                      </label>
                      <input
                        type="text"
                        value={broadcastFooter}
                        onChange={(e) => setBroadcastFooter(e.target.value)}
                        placeholder="e.g. Sent via My Community Bot"
                        className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-neutral-700">
                        Clone Admin Telegram IDs (comma-separated)
                      </label>
                      <input
                        type="text"
                        value={cloneAdminsText}
                        onChange={(e) => setCloneAdminsText(e.target.value)}
                        placeholder="e.g. 123456789, 987654321"
                        className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-xs"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                    <label className="flex items-center gap-2 rounded-lg border border-neutral-200 p-2.5 font-semibold">
                      <input
                        type="checkbox"
                        checked={autoSyncCommands}
                        onChange={(e) => setAutoSyncCommands(e.target.checked)}
                        className="accent-red-600"
                      />
                      Auto-Sync Menus
                    </label>
                    <label className="flex items-center gap-2 rounded-lg border border-neutral-200 p-2.5 font-semibold">
                      <input
                        type="checkbox"
                        checked={allowGroupBroadcast}
                        onChange={(e) => setAllowGroupBroadcast(e.target.checked)}
                        className="accent-red-600"
                      />
                      Allow Group Cast
                    </label>
                    <label className="flex items-center gap-2 rounded-lg border border-neutral-200 p-2.5 font-semibold">
                      <input
                        type="checkbox"
                        checked={allowChannelBroadcast}
                        onChange={(e) => setAllowChannelBroadcast(e.target.checked)}
                        className="accent-red-600"
                      />
                      Allow Channel Cast
                    </label>
                  </div>

                  {/* Per-Clone Maintenance Controls */}
                  <div className="space-y-2.5 rounded-lg border border-amber-200 bg-amber-50/40 p-3.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-xs font-bold text-neutral-900">
                        <Wrench className="h-3.5 w-3.5 text-red-600" />
                        Per-Clone Maintenance Mode
                      </div>
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-neutral-800">
                        <input
                          type="checkbox"
                          checked={maintenanceEnabled}
                          onChange={(e) => setMaintenanceEnabled(e.target.checked)}
                          className="accent-red-600"
                        />
                        {maintenanceEnabled ? 'Enabled (Owner/Admins Only)' : 'Off'}
                      </label>
                    </div>
                    <input
                      type="text"
                      value={maintenanceMessage}
                      onChange={(e) => setMaintenanceMessage(e.target.value)}
                      placeholder="Maintenance notice shown to non-owner users on this clone…"
                      className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs"
                    />
                  </div>

                  {/* Per-Clone Shared Feature Module Toggles */}
                  <div className="space-y-2">
                    <p className="text-xs font-bold text-neutral-800">
                      Enabled Shared Engine Modules (Preserved on Feature Sync)
                    </p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {MODULE_LABELS.map((m) => (
                        <label
                          key={m.key}
                          className="flex items-start gap-2.5 rounded-lg border border-neutral-200 p-2.5 text-xs"
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(enabledModules[m.key])}
                            onChange={(e) =>
                              setEnabledModules((prev) => ({
                                ...prev,
                                [m.key]: e.target.checked,
                              }))
                            }
                            className="mt-0.5 accent-red-600"
                          />
                          <div>
                            <p className="font-semibold text-neutral-900">{m.label}</p>
                            <p className="text-[11px] text-neutral-500">{m.desc}</p>
                          </div>
                        </label>
                      ))}
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={busy === 'save-settings'}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {busy === 'save-settings' ? 'Saving…' : 'Save Clone Settings'}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
