import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  AtSign,
  CheckCircle2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Square,
  Terminal,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type {
  BotCommandInfo,
  IntegrationStatus,
  TagTaskDashboardRecord,
  TagTasksResponse,
} from '../types/api';

type ControlTab = 'health' | 'commands' | 'tagging';

const PRIORITY_TAG_COMMANDS = new Set([
  'tagall',
  'tagadmins',
  'admintag',
  'ownertag',
  'tagstop',
  'tagpause',
  'tagresume',
  'taghelp',
  'tagstatus',
  'tagcancel',
]);

export const BotCommandAndTagPanel: React.FC = () => {
  const { user, profile, getIdToken } = useAuth();
  const isAdmin = profile?.role === 'admin';

  const [activeTab, setActiveTab] = useState<ControlTab>('health');

  // Live Health state
  const [health, setHealth] = useState<IntegrationStatus | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [syncingMenus, setSyncingMenus] = useState(false);

  // Command Manager state
  const [commands, setCommands] = useState<BotCommandInfo[]>([]);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const [commandSearch, setCommandSearch] = useState('');
  const [commandCategory, setCommandCategory] = useState<string>('all');

  // Member Tag Controls state
  const [tagData, setTagData] = useState<TagTasksResponse | null>(null);
  const [tagLoading, setTagLoading] = useState(false);
  const [tagGroupId, setTagGroupId] = useState<string>('');
  const [tagType, setTagType] = useState<'all' | 'admins' | 'owner' | 'online'>('all');
  const [tagMessage, setTagMessage] = useState('');
  const [tagBusy, setTagBusy] = useState<string | null>(null);

  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelNotice, setPanelNotice] = useState<string | null>(null);

  const loadHealth = useCallback(async (forceRefresh = false) => {
    setHealthLoading(true);
    setHealthError(null);
    try {
      const qs = forceRefresh ? '?refresh=true&includeMenus=true' : '?includeMenus=true';
      const data = await apiRequest<IntegrationStatus>(`/api/integration/status${qs}`);
      setHealth(data);
    } catch (err) {
      setHealthError(err instanceof Error ? err.message : 'Unable to fetch live bot health.');
    } finally {
      setHealthLoading(false);
    }
  }, []);

  const loadCommands = useCallback(async () => {
    setCommandsLoading(true);
    try {
      const data = await apiRequest<{ total: number; commands: BotCommandInfo[] }>(
        '/api/bot/commands'
      );
      setCommands(data.commands || []);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Unable to load bot commands.');
    } finally {
      setCommandsLoading(false);
    }
  }, []);

  const loadTagTasks = useCallback(async () => {
    if (!user) return;
    setTagLoading(true);
    try {
      const token = await getIdToken();
      const data = await apiRequest<TagTasksResponse>('/api/tag-tasks', { token });
      setTagData(data);
      setTagGroupId((prev) => {
        if (prev && data.groups.some((g) => String(g.id) === prev)) return prev;
        return data.groups[0] ? String(data.groups[0].id) : '';
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Unable to load Member Tag tasks.');
    } finally {
      setTagLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    loadHealth(false);
    loadCommands();
  }, [loadHealth, loadCommands]);

  useEffect(() => {
    if (user && activeTab === 'tagging') {
      loadTagTasks();
    }
  }, [user, activeTab, loadTagTasks]);

  // Auto-refresh tag tasks while any task is running
  useEffect(() => {
    if (activeTab !== 'tagging' || !tagData || tagData.activeCount === 0) return;
    const timer = setInterval(() => {
      loadTagTasks();
    }, 4000);
    return () => clearInterval(timer);
  }, [activeTab, tagData, loadTagTasks]);

  const handleSyncMainCommands = async () => {
    if (!user || !isAdmin) return;
    setSyncingMenus(true);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/admin/telegram/sync-commands', {
        method: 'POST',
        token,
      });
      setPanelNotice('Main Telegram bot command menus synced with Telegram API.');
      await loadHealth(true);
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Unable to sync Telegram command menus.');
    } finally {
      setSyncingMenus(false);
    }
  };

  const handleStartTagTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !tagGroupId) return;
    setTagBusy('start');
    setPanelError(null);
    setPanelNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ ok: boolean; task: TagTaskDashboardRecord }>(
        '/api/tag-tasks/start',
        {
          method: 'POST',
          token,
          body: {
            groupId: Number(tagGroupId),
            tagType,
            message: tagMessage.trim() || undefined,
          },
        }
      );
      setTagMessage('');
      setPanelNotice(
        `Tag task #${res.task.id} started (${res.task.totalTargets} eligible member${
          res.task.totalTargets === 1 ? '' : 's'
        }).`
      );
      await loadTagTasks();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : 'Unable to start Member Tag task.');
    } finally {
      setTagBusy(null);
    }
  };

  const handleTagTaskAction = async (taskId: number, action: 'pause' | 'resume' | 'stop') => {
    if (!user) return;
    setTagBusy(`${action}:${taskId}`);
    setPanelError(null);
    setPanelNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/tag-tasks/${taskId}/${action}`, {
        method: 'POST',
        token,
      });
      setPanelNotice(`Tag task #${taskId}: ${action} executed.`);
      await loadTagTasks();
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : `Unable to ${action} tag task.`);
    } finally {
      setTagBusy(null);
    }
  };

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const c of commands) set.add(c.category);
    return ['all', 'member_tag', ...Array.from(set).sort()];
  }, [commands]);

  const filteredCommands = useMemo(() => {
    const q = commandSearch.trim().toLowerCase();
    return commands.filter((c) => {
      if (commandCategory === 'member_tag') {
        if (!PRIORITY_TAG_COMMANDS.has(c.command)) return false;
      } else if (commandCategory !== 'all' && c.category !== commandCategory) {
        return false;
      }
      if (!q) return true;
      return (
        c.command.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.usage.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q)
      );
    });
  }, [commands, commandCategory, commandSearch]);

  const poller = health?.poller;
  const isWebhookLive = Boolean(health?.status === 'CONNECTED' && health?.webhookConnected);
  const isPollingLive = Boolean(
    health?.botConnected &&
      !health?.webhookConnected &&
      poller?.started &&
      !poller?.pausedForWebhook &&
      !poller?.lastError
  );

  return (
    <section className="overflow-hidden rounded-2xl border border-white/10 bg-[#09090c] text-white shadow-xl">
      {/* Top Bar */}
      <div className="border-b border-white/10 bg-gradient-to-r from-[#12090b] via-[#0b0b0f] to-[#09090c] px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded border border-red-500/40 bg-red-600/15 px-2 py-0.5 font-mono text-[10px] font-bold tracking-wider text-red-400 uppercase">
                Main Bot Command Deck
              </span>
              {health?.bot?.username && (
                <span className="font-mono text-xs font-semibold text-white">
                  @{health.bot.username}
                </span>
              )}
              {health && (
                <span
                  className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                    isWebhookLive
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      : isPollingLive
                        ? 'border-red-500/40 bg-red-600/15 text-red-200'
                        : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      isWebhookLive
                        ? 'bg-emerald-400'
                        : isPollingLive
                          ? 'bg-red-500'
                          : 'bg-amber-400'
                    }`}
                  />
                  {isWebhookLive
                    ? 'Webhook Live'
                    : isPollingLive
                      ? 'Live Polling Active'
                      : health.botConnected
                        ? 'Attention Needed'
                        : 'Offline'}
                </span>
              )}
            </div>
            <h2 className="mt-1.5 font-display text-lg font-bold tracking-tight text-white">
              Live Telegram Runtime, Commands &amp; Member Tag Controls
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && (
              <button
                type="button"
                onClick={handleSyncMainCommands}
                disabled={syncingMenus}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/45 bg-red-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-red-700 disabled:opacity-50"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {syncingMenus ? 'Syncing…' : 'Sync Menus'}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                loadHealth(true);
                if (activeTab === 'tagging' && user) loadTagTasks();
              }}
              disabled={healthLoading || tagLoading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/15 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${healthLoading || tagLoading ? 'animate-spin' : ''}`}
              />
              Refresh Live State
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="mt-4 flex flex-wrap gap-1.5">
          {(
            [
              { id: 'health', label: 'Live Connection & Health', icon: Activity },
              {
                id: 'commands',
                label: `Command Registry (${commands.length || health?.totalImplementedCommands || 0})`,
                icon: Terminal,
              },
              {
                id: 'tagging',
                label: `Member Tag Controls${
                  tagData && tagData.activeCount > 0 ? ` (${tagData.activeCount} active)` : ''
                }`,
                icon: AtSign,
              },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                  active
                    ? 'bg-red-600 text-white shadow-sm'
                    : 'border border-white/10 bg-white/[0.03] text-neutral-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Notices & Errors */}
      {(healthError || panelError || panelNotice) && (
        <div className="space-y-2 border-b border-white/10 px-5 py-3">
          {(healthError || panelError) && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/45 bg-red-600/15 px-3.5 py-2.5 text-xs text-red-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <span>{healthError || panelError}</span>
            </div>
          )}
          {panelNotice && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2.5 text-xs text-emerald-200">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span>{panelNotice}</span>
            </div>
          )}
        </div>
      )}

      {/* Tab 1: Live Health */}
      {activeTab === 'health' && (
        <div className="space-y-4 p-5">
          {!health ? (
            <div className="h-32 animate-pulse rounded-xl border border-white/10 bg-white/5" />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-xl border border-white/10 bg-[#111116] p-3.5">
                  <p className="text-[11px] font-medium text-neutral-400">Transport Mode</p>
                  <p className="mt-1 font-mono text-sm font-bold text-white uppercase">
                    {isWebhookLive
                      ? 'HTTPS Webhook'
                      : isPollingLive
                        ? 'Live Polling'
                        : poller?.pausedForWebhook
                          ? 'Paused'
                          : 'Disconnected'}
                  </p>
                  <p className="mt-1 text-[11px] text-neutral-400">
                    {health.bot ? `ID ${health.bot.id}` : 'No bot token'}
                  </p>
                </div>

                <div className="rounded-xl border border-white/10 bg-[#111116] p-3.5">
                  <p className="text-[11px] font-medium text-neutral-400">Pending Updates</p>
                  <p
                    className={`mt-1 font-display text-2xl font-bold tabular-nums ${
                      (health.webhook?.pendingUpdateCount ?? 0) > 25
                        ? 'text-red-400'
                        : 'text-white'
                    }`}
                  >
                    {(health.webhook?.pendingUpdateCount ?? 0).toLocaleString()}
                  </p>
                  <p className="mt-1 font-mono text-[10px] text-neutral-400 tabular-nums">
                    Offset: {poller?.lastAcknowledgedOffset ?? '—'}
                  </p>
                </div>

                <div className="rounded-xl border border-white/10 bg-[#111116] p-3.5">
                  <p className="text-[11px] font-medium text-neutral-400">Last Live Poll</p>
                  <p className="mt-1 font-mono text-sm font-bold text-white tabular-nums">
                    {poller?.lastPollAt
                      ? new Date(poller.lastPollAt).toLocaleTimeString()
                      : isWebhookLive
                        ? 'Push Mode'
                        : 'Never'}
                  </p>
                  <p className="mt-1 font-mono text-[10px] text-neutral-400 tabular-nums">
                    Dead-lettered: {poller?.deadLetteredCount ?? 0}
                  </p>
                </div>

                <div className="rounded-xl border border-white/10 bg-[#111116] p-3.5">
                  <p className="text-[11px] font-medium text-neutral-400">Command Menus</p>
                  <p className="mt-1 font-display text-2xl font-bold text-white tabular-nums">
                    {health.totalImplementedCommands ?? commands.length}
                  </p>
                  <p className="mt-1 font-mono text-[10px] text-neutral-400 tabular-nums">
                    {health.commandMenus
                      ? `Private ${health.commandMenus.allPrivateChatsCount} · Group ${health.commandMenus.allGroupChatsCount}`
                      : 'Verified registry'}
                  </p>
                </div>
              </div>

              {/* Honest Runtime & 24/7 Deployment Detail Box */}
              <div className="rounded-xl border border-white/10 bg-[#111116] p-4 text-xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-white">Real Backend &amp; Deployment Telemetry</span>
                    {health.deployment && (
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                          health.deployment.alwaysOnVerified
                            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                            : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {health.deployment.alwaysOnVerified
                          ? 'Cloud Run Production Verified'
                          : 'AI Studio Preview (Non-24/7)'}
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-[10px] text-neutral-400">
                    Checked {new Date(health.checkedAt).toLocaleTimeString()}
                  </span>
                </div>

                <p className="leading-relaxed text-neutral-300">{health.reason}</p>

                {health.deployment && (
                  <div className="grid grid-cols-1 gap-2 rounded-lg border border-white/10 bg-[#09090c] p-3 font-mono text-[11px] sm:grid-cols-2 lg:grid-cols-3">
                    <div>
                      <span className="text-neutral-500">Runtime: </span>
                      <span className="text-white">
                        {health.deployment.kService || health.deployment.nodeEnv}
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">Uptime / RAM: </span>
                      <span className="text-white tabular-nums">
                        {Math.floor(health.deployment.uptimeSeconds / 60)}m · {health.deployment.memoryMb} MB
                      </span>
                    </div>
                    <div>
                      <span className="text-neutral-500">Duplicates Blocked: </span>
                      <span className="text-white tabular-nums">
                        {health.deployment.duplicateUpdatesBlocked}
                      </span>
                    </div>
                    <div className="sm:col-span-2 lg:col-span-3 truncate">
                      <span className="text-neutral-500">Active Webhook URL: </span>
                      <span className="text-neutral-200">
                        {health.webhook?.url || 'None registered (conflict-safe polling active)'}
                      </span>
                    </div>
                  </div>
                )}

                {(poller?.lastError ||
                  health.webhook?.lastErrorMessage ||
                  health.deployment?.lastWebhookRecoveryError) && (
                  <div className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-600/15 p-3 text-xs text-red-200">
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                    <div className="space-y-1 font-mono text-[11px]">
                      {poller?.lastError && <p>Poller error: {poller.lastError}</p>}
                      {health.webhook?.lastErrorMessage && (
                        <p>Telegram webhook error: {health.webhook.lastErrorMessage}</p>
                      )}
                      {health.deployment?.lastWebhookRecoveryError && (
                        <p>Webhook recovery error: {health.deployment.lastWebhookRecoveryError}</p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab 2: Command Registry */}
      {activeTab === 'commands' && (
        <div className="space-y-4 p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
              <input
                type="text"
                value={commandSearch}
                onChange={(e) => setCommandSearch(e.target.value)}
                placeholder="Search /start, /help, /tagall, /broadcast, /rank…"
                className="w-full rounded-lg border border-white/15 bg-[#111116] py-2 pr-3 pl-9 text-xs text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {categories.slice(0, 8).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCommandCategory(cat)}
                  className={`rounded-md px-2.5 py-1.5 font-mono text-[10px] font-bold uppercase transition ${
                    commandCategory === cat
                      ? 'bg-red-600 text-white'
                      : 'border border-white/10 bg-white/5 text-neutral-300 hover:bg-white/10'
                  }`}
                >
                  {cat === 'member_tag' ? 'Member Tag' : cat.replace(/_/g, ' ')}
                </button>
              ))}
            </div>
          </div>

          {commandsLoading ? (
            <div className="h-40 animate-pulse rounded-xl border border-white/10 bg-white/5" />
          ) : (
            <div className="max-h-96 overflow-y-auto rounded-xl border border-white/10 bg-[#111116]">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 border-b border-white/10 bg-[#0b0b0f] text-[10px] font-bold tracking-wider text-neutral-400 uppercase">
                  <tr>
                    <th className="px-3.5 py-2.5">Command</th>
                    <th className="px-3.5 py-2.5">Description</th>
                    <th className="hidden px-3.5 py-2.5 sm:table-cell">Category</th>
                    <th className="px-3.5 py-2.5 text-right">Access</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {filteredCommands.map((cmd) => (
                    <tr key={cmd.command} className="hover:bg-white/[0.03]">
                      <td className="px-3.5 py-2.5 align-top font-mono font-bold text-red-400">
                        /{cmd.command}
                        {cmd.usage !== `/${cmd.command}` && (
                          <p className="mt-0.5 text-[10px] font-normal text-neutral-500">
                            {cmd.usage}
                          </p>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 align-top text-neutral-200">
                        {cmd.description}
                      </td>
                      <td className="hidden px-3.5 py-2.5 align-top font-mono text-[10px] text-neutral-400 uppercase sm:table-cell">
                        {cmd.category}
                      </td>
                      <td className="px-3.5 py-2.5 text-right align-top">
                        <span className="inline-block rounded border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-neutral-200 uppercase">
                          {cmd.access.replace(/_/g, ' ')}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {filteredCommands.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-xs text-neutral-400">
                        No commands match your filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Member Tag Controls */}
      {activeTab === 'tagging' && (
        <div className="space-y-5 p-5">
          {/* Quick Command Reference */}
          <div className="rounded-xl border border-red-600/30 bg-red-950/20 px-4 py-3 text-xs text-neutral-200">
            <span className="font-bold text-red-400">Telegram Group Commands: </span>
            <span className="font-mono text-[11px]">
              /tagall · /tagadmins · /admintag · /ownertag · /tagpause · /tagresume · /tagstop ·
              /tagstatus · /taghelp
            </span>
            <p className="mt-1 text-[11px] text-neutral-400">
              Uses real tracked &amp; eligible group members, safe rate-limited batches, FloodWait
              backoff, and automatic opt-out protection (/tagoptout).
            </p>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
            {/* Launch Form */}
            <form
              onSubmit={handleStartTagTask}
              className="space-y-3.5 rounded-xl border border-white/10 bg-[#111116] p-4 lg:col-span-2"
            >
              <h3 className="font-display text-sm font-bold text-white">Start Member Tag Task</h3>

              <div>
                <label className="mb-1 block text-xs font-semibold text-neutral-300">
                  Verified Telegram Group
                </label>
                <select
                  value={tagGroupId}
                  onChange={(e) => setTagGroupId(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-[#09090c] px-3 py-2 text-xs text-white focus:border-red-500 focus:outline-none"
                  required
                >
                  {!tagData || tagData.groups.length === 0 ? (
                    <option value="">No eligible groups available</option>
                  ) : (
                    tagData.groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title} ({g.memberCount.toLocaleString()} members)
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-neutral-300">
                  Target Audience
                </label>
                <select
                  value={tagType}
                  onChange={(e) =>
                    setTagType(e.target.value as 'all' | 'admins' | 'owner' | 'online')
                  }
                  className="w-full rounded-lg border border-white/15 bg-[#09090c] px-3 py-2 text-xs text-white focus:border-red-500 focus:outline-none"
                >
                  <option value="all">All Eligible Members (/tagall)</option>
                  <option value="admins">Group Administrators (/tagadmins)</option>
                  <option value="owner">Group Owner (/ownertag)</option>
                  <option value="online">Recently Active Members (/tagonline)</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-neutral-300">
                  Announcement Note (Optional)
                </label>
                <textarea
                  rows={3}
                  value={tagMessage}
                  onChange={(e) => setTagMessage(e.target.value)}
                  maxLength={400}
                  placeholder="Optional message posted above the member mentions…"
                  className="w-full rounded-lg border border-white/15 bg-[#09090c] px-3 py-2 text-xs text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={tagBusy === 'start' || !tagGroupId}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-700 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {tagBusy === 'start' ? 'Starting Tag Task…' : 'Start Tag Task'}
              </button>
            </form>

            {/* Live & Recent Tasks */}
            <div className="space-y-3 rounded-xl border border-white/10 bg-[#111116] p-4 lg:col-span-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-bold text-white">
                  Live &amp; Recent Member Tag Tasks
                </h3>
                <span className="font-mono text-[11px] text-neutral-400 tabular-nums">
                  {tagData?.tasks.length ?? 0} total
                </span>
              </div>

              {!tagData || tagData.tasks.length === 0 ? (
                <div className="rounded-lg border border-dashed border-white/15 p-6 text-center text-xs text-neutral-400">
                  No Member Tag tasks recorded yet. Start one on the left or run{' '}
                  <code className="font-mono text-red-400">/tagall</code> in a Telegram group.
                </div>
              ) : (
                <div className="max-h-80 space-y-2.5 overflow-y-auto pr-1">
                  {tagData.tasks.map((task) => {
                    const pct =
                      task.totalTargets > 0
                        ? Math.min(100, Math.round((task.taggedCount / task.totalTargets) * 100))
                        : 0;
                    const isRunning = task.status === 'running';
                    const isPaused = task.status === 'paused';

                    return (
                      <div
                        key={task.id}
                        className="rounded-lg border border-white/10 bg-[#09090c] p-3.5 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate font-bold text-white">
                              #{task.id} · {task.groupTitle || task.telegramChatId}
                            </p>
                            <p className="mt-0.5 font-mono text-[10px] text-neutral-400 uppercase">
                              Mode: {task.tagType} · By {task.startedByName} ·{' '}
                              {new Date(task.startedAt).toLocaleString()}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                              isRunning
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                : isPaused
                                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                                  : task.status === 'completed'
                                    ? 'border-white/15 bg-white/10 text-white'
                                    : 'border-red-500/40 bg-red-600/15 text-red-300'
                            }`}
                          >
                            {task.status}
                          </span>
                        </div>

                        {/* Progress Bar */}
                        <div className="mt-2.5">
                          <div className="mb-1 flex items-center justify-between font-mono text-[11px] tabular-nums">
                            <span className="text-neutral-300">
                              {task.taggedCount}/{task.totalTargets} tagged
                              {task.skippedCount > 0 ? ` · ${task.skippedCount} skipped` : ''}
                              {task.failedCount > 0 ? ` · ${task.failedCount} failed` : ''}
                            </span>
                            <span className="font-bold text-red-400">{pct}%</span>
                          </div>
                          <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                            <div
                              className="h-full rounded-full bg-red-600 transition-all"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>

                        {task.lastError && (
                          <p className="mt-2 font-mono text-[11px] text-red-400">
                            Error: {task.lastError}
                          </p>
                        )}

                        {(isRunning || isPaused) && (
                          <div className="mt-3 flex flex-wrap gap-2">
                            {isRunning && (
                              <button
                                type="button"
                                disabled={Boolean(tagBusy)}
                                onClick={() => handleTagTaskAction(task.id, 'pause')}
                                className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-white/15 disabled:opacity-50"
                              >
                                <Pause className="h-3 w-3" /> Pause
                              </button>
                            )}
                            {isPaused && (
                              <button
                                type="button"
                                disabled={Boolean(tagBusy)}
                                onClick={() => handleTagTaskAction(task.id, 'resume')}
                                className="inline-flex items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                              >
                                <Play className="h-3 w-3" /> Resume
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={Boolean(tagBusy)}
                              onClick={() => handleTagTaskAction(task.id, 'stop')}
                              className="inline-flex items-center gap-1 rounded-md border border-red-500/45 bg-red-600/20 px-2.5 py-1 text-[11px] font-semibold text-red-200 hover:bg-red-600/35 disabled:opacity-50"
                            >
                              <Square className="h-3 w-3" /> Stop
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
