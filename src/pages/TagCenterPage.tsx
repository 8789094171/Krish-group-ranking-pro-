import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AtSign,
  Ban,
  CheckCircle2,
  Crown,
  Info,
  Loader2,
  LogIn,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings,
  Shield,
  Square,
  Terminal,
  UserCheck,
  UserMinus,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface TagCenterPageProps {
  onNavigateAuth: () => void;
  onOpenConnect: () => void;
}

interface TagCenterGroupSummary {
  id: number;
  telegramChatId: string;
  title: string;
  username: string | null;
  memberCount: number;
  botStatus: string;
  trackedCount: number;
  eligibleCount: number;
}

interface TagCenterMember {
  id: number;
  telegramUserId: string;
  username: string | null;
  firstName: string;
  lastName: string | null;
  isBot: boolean;
  isAdmin: boolean;
  status: string;
  messageCount: number;
  lastSeenAt: string;
  optedOut: boolean;
  eligible: boolean;
  skipReason: string | null;
}

interface TagCenterTask {
  id: number;
  groupId: number;
  groupTitle: string | null;
  telegramChatId: string;
  botId: number | null;
  tagType: 'all' | 'admins' | 'owner' | 'online';
  status: 'running' | 'paused' | 'completed' | 'stopped' | 'cancelled' | 'failed';
  source: string;
  startedByTelegramId: string;
  startedByName: string;
  reasonMessage: string;
  totalTargets: number;
  taggedCount: number;
  skippedCount: number;
  failedCount: number;
  cursorIndex: number;
  batchSize: number;
  batchDelayMs: number;
  lastError: string | null;
  startedAt: string;
  pausedAt: string | null;
  completedAt: string | null;
}

interface TagCenterOverview {
  groups: TagCenterGroupSummary[];
  selectedGroup: {
    id: number;
    telegramChatId: string;
    title: string;
    username: string | null;
    memberCount: number;
    botStatus: string;
  } | null;
  settings: {
    tagCooldownSeconds: number;
    tagBatchSize: number;
    tagDelayMs: number;
    tagDefaultMessage: string;
  } | null;
  registry: {
    totalTracked: number;
    telegramMemberCount: number;
    registryComplete: boolean;
    eligibleCount: number;
    adminCount: number;
    optedOutCount: number;
    skippedCount: number;
    members: TagCenterMember[];
  };
  activeTasks: TagCenterTask[];
}

type ConfigTab = 'settings' | 'eligibility';

const TELEGRAM_TAG_COMMANDS = [
  { cmd: '/tagall', desc: 'Tag all available & eligible group members in safe batches' },
  { cmd: '/tagadmins', desc: 'Tag all live group administrators' },
  { cmd: '/admintag', desc: 'Admin tagging alias for /tagadmins' },
  { cmd: '/ownertag', desc: 'Tag the verified group owner' },
  { cmd: '/tagstop', desc: 'Stop active tagging immediately (even during FloodWait)' },
  { cmd: '/taghelp', desc: 'Display all member tag commands & safety details' },
];

export const TagCenterPage: React.FC<TagCenterPageProps> = ({
  onNavigateAuth,
  onOpenConnect,
}) => {
  const { user, loading: authLoading, getIdToken } = useAuth();

  const [overview, setOverview] = useState<TagCenterOverview | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Composer & action states
  const [messageInput, setMessageInput] = useState('');
  const [launchingType, setLaunchingType] = useState<string | null>(null);
  const [controllingTaskId, setControllingTaskId] = useState<number | null>(null);
  const [syncingAdmins, setSyncingAdmins] = useState(false);

  // Config & member eligibility states
  const [activeTab, setActiveTab] = useState<ConfigTab>('settings');
  const [memberSearch, setMemberSearch] = useState('');
  const [togglingOptOutId, setTogglingOptOutId] = useState<string | null>(null);

  // Group tag settings form
  const [cooldownSec, setCooldownSec] = useState(60);
  const [batchSize, setBatchSize] = useState(5);
  const [delayMs, setDelayMs] = useState(1500);
  const [defaultMessage, setDefaultMessage] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);

  const loadOverview = useCallback(
    async (opts?: { groupId?: number | null; silent?: boolean }) => {
      if (!user) {
        setLoading(false);
        return;
      }
      if (!opts?.silent) {
        setRefreshing(true);
      }
      setError(null);
      try {
        const token = await getIdToken();
        const gid = opts?.groupId !== undefined ? opts.groupId : selectedGroupId;
        const query = gid ? `?groupId=${gid}` : '';
        const data = await apiRequest<TagCenterOverview>(`/api/tag-center/overview${query}`, {
          token,
        });
        setOverview(data);
        if (data.selectedGroup && data.selectedGroup.id !== selectedGroupId) {
          setSelectedGroupId(data.selectedGroup.id);
        }
        if (data.settings && !opts?.silent) {
          setCooldownSec(data.settings.tagCooldownSeconds);
          setBatchSize(data.settings.tagBatchSize);
          setDelayMs(data.settings.tagDelayMs);
          setDefaultMessage(data.settings.tagDefaultMessage || '');
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load Member Tag System.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [user, getIdToken, selectedGroupId]
  );

  useEffect(() => {
    if (!authLoading) {
      void loadOverview();
    }
  }, [authLoading, user, loadOverview]);

  // Poll live status ONLY while a tag job is actively running or paused
  const hasActiveRun = (overview?.activeTasks?.length ?? 0) > 0;
  useEffect(() => {
    if (!user || !hasActiveRun) return;
    const timer = window.setInterval(() => {
      void loadOverview({ silent: true });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [user, hasActiveRun, loadOverview]);

  const selectedGroup = overview?.selectedGroup ?? null;
  const activeTasks = overview?.activeTasks ?? [];
  const selectedActiveTask = useMemo(() => {
    if (!selectedGroup) return null;
    return activeTasks.find((t) => t.groupId === selectedGroup.id) ?? null;
  }, [activeTasks, selectedGroup]);

  const filteredMembers = useMemo(() => {
    const list = overview?.registry.members ?? [];
    const q = memberSearch.trim().toLowerCase();
    return list.filter((m) => {
      if (m.isBot) return false;
      if (!q) return true;
      return (
        m.firstName.toLowerCase().includes(q) ||
        (m.lastName || '').toLowerCase().includes(q) ||
        (m.username || '').toLowerCase().includes(q) ||
        m.telegramUserId.includes(q)
      );
    });
  }, [overview?.registry.members, memberSearch]);

  const handleGroupChange = async (newGroupId: number) => {
    setSelectedGroupId(newGroupId);
    setFeedback(null);
    await loadOverview({ groupId: newGroupId });
  };

  const handleSyncAdmins = async () => {
    if (!selectedGroup || syncingAdmins) return;
    setSyncingAdmins(true);
    setFeedback(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ ok: boolean; syncedAdminsCount: number; groupTitle: string }>(
        `/api/tag-center/groups/${selectedGroup.id}/sync-admins`,
        { method: 'POST', token }
      );
      setFeedback({
        type: 'success',
        text: `Synced ${res.syncedAdminsCount} live administrator(s) from Telegram for ${res.groupTitle}.`,
      });
      await loadOverview({ groupId: selectedGroup.id });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to sync group admins.',
      });
    } finally {
      setSyncingAdmins(false);
    }
  };

  const handleStartTag = async (tagType: 'all' | 'admins' | 'owner') => {
    if (!selectedGroup || launchingType) return;
    setLaunchingType(tagType);
    setFeedback(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ ok: boolean; task: TagCenterTask }>(
        '/api/tag-center/tasks/start',
        {
          method: 'POST',
          token,
          body: {
            groupId: selectedGroup.id,
            tagType,
            message: messageInput.trim(),
          },
        }
      );
      const label =
        tagType === 'all' ? 'Tag All Eligible' : tagType === 'admins' ? 'Tag Admins' : 'Tag Owner';
      setFeedback({
        type: 'success',
        text: `${label} started for ${res.task.totalTargets} eligible member(s) in safe batches.`,
      });
      setMessageInput('');
      await loadOverview({ groupId: selectedGroup.id, silent: true });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to start tagging.',
      });
    } finally {
      setLaunchingType(null);
    }
  };

  const handleTaskAction = async (
    taskId: number,
    action: 'pause' | 'resume' | 'stop'
  ) => {
    if (controllingTaskId !== null) return;
    setControllingTaskId(taskId);
    setFeedback(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/tag-center/tasks/${taskId}/${action}`, {
        method: 'POST',
        token,
      });
      const verb =
        action === 'pause' ? 'paused' : action === 'resume' ? 'resumed' : 'stopped immediately';
      setFeedback({
        type: 'success',
        text: `Tagging ${verb}.`,
      });
      await loadOverview({ silent: true });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : `Unable to ${action} tagging.`,
      });
    } finally {
      setControllingTaskId(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroup || savingSettings) return;
    setSavingSettings(true);
    setFeedback(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/tag-center/groups/${selectedGroup.id}/settings`, {
        method: 'PATCH',
        token,
        body: {
          tagCooldownSeconds: Math.max(10, Math.min(600, Number(cooldownSec) || 60)),
          tagBatchSize: Math.max(1, Math.min(10, Number(batchSize) || 5)),
          tagDelayMs: Math.max(500, Math.min(10000, Number(delayMs) || 1500)),
          tagDefaultMessage: defaultMessage.trim(),
        },
      });
      setFeedback({
        type: 'success',
        text: 'Group tagging settings saved.',
      });
      await loadOverview({ groupId: selectedGroup.id, silent: true });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleOptOut = async (member: TagCenterMember) => {
    if (!selectedGroup || togglingOptOutId) return;
    setTogglingOptOutId(member.telegramUserId);
    setFeedback(null);
    try {
      const token = await getIdToken();
      await apiRequest(
        `/api/tag-center/groups/${selectedGroup.id}/members/${member.telegramUserId}/opt-out`,
        {
          method: 'POST',
          token,
          body: { optedOut: !member.optedOut },
        }
      );
      setFeedback({
        type: 'success',
        text: !member.optedOut
          ? `${member.firstName} opted out — will be skipped in future tags.`
          : `${member.firstName} re-enabled for group tagging.`,
      });
      await loadOverview({ groupId: selectedGroup.id, silent: true });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to update member opt-out status.',
      });
    } finally {
      setTogglingOptOutId(null);
    }
  };

  if (authLoading || loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="flex items-center gap-3 text-sm font-semibold text-neutral-600">
          <Loader2 className="h-5 w-5 animate-spin text-red-600" />
          Loading Member Tag System...
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-neutral-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-red-600 text-white">
          <AtSign className="h-6 w-6" />
        </div>
        <h2 className="text-xl font-black tracking-tight text-neutral-950">
          Sign In Required
        </h2>
        <p className="mt-2 text-sm text-neutral-600">
          Sign in with an authorized admin or group owner account to launch real Telegram member tags.
        </p>
        <button
          onClick={onNavigateAuth}
          className="mt-5 inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-red-700"
        >
          <LogIn className="h-4 w-4" />
          Sign In
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Group Selector */}
      <div className="rounded-2xl border border-neutral-900 bg-neutral-950 p-6 text-white shadow-sm">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-red-500">
              KRISH GROUP RANKING PRO · TELEGRAM TAG ENGINE
            </p>
            <h1 className="mt-1 text-2xl font-black tracking-tight text-white">
              Unlimited Member Tag System
            </h1>
            <p className="mt-1 text-sm text-neutral-400">
              Safe batched mentions with zero artificial cap, automatic FloodWait cooldown &amp; resume, zero duplicate mentions, and instant stop.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {overview && overview.groups.length > 0 && (
              <select
                value={selectedGroup?.id ?? ''}
                onChange={(e) => void handleGroupChange(Number(e.target.value))}
                aria-label="Select Telegram Group"
                className="min-w-[220px] rounded-xl border border-neutral-700 bg-neutral-900 px-3.5 py-2.5 text-sm font-semibold text-white outline-none transition focus:border-red-500"
              >
                {overview.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title} ({g.eligibleCount} eligible)
                  </option>
                ))}
              </select>
            )}

            {selectedGroup && (
              <button
                onClick={() => void handleSyncAdmins()}
                disabled={syncingAdmins}
                className="inline-flex items-center gap-2 rounded-xl border border-neutral-700 bg-neutral-900 px-3.5 py-2.5 text-xs font-bold uppercase tracking-wider text-white transition hover:border-red-500 hover:text-red-400 disabled:opacity-50"
              >
                {syncingAdmins ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Shield className="h-3.5 w-3.5 text-red-500" />
                )}
                Sync Live Admins
              </button>
            )}

            <button
              onClick={() => void loadOverview()}
              disabled={refreshing}
              title="Refresh group member availability"
              className="inline-flex items-center gap-1.5 rounded-xl border border-neutral-700 bg-neutral-900 px-3 py-2.5 text-xs font-bold text-neutral-200 transition hover:border-neutral-500 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>
      </div>

      {/* Feedback / Error Banner */}
      {error && (
        <div className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div
          className={`flex items-start gap-3 rounded-xl border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-neutral-900 bg-neutral-950 text-white'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-red-500" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* No Groups Connected */}
      {overview && overview.groups.length === 0 ? (
        <div className="rounded-2xl border border-neutral-200 bg-white p-8 text-center shadow-sm">
          <Users className="mx-auto h-10 w-10 text-neutral-400" />
          <h2 className="mt-3 text-lg font-black text-neutral-950">No Verified Telegram Groups</h2>
          <p className="mt-1 text-sm text-neutral-600">
            Connect a Telegram group where the bot is an administrator to start tagging members.
          </p>
          <button
            onClick={onOpenConnect}
            className="mt-4 inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-red-700"
          >
            <Plus className="h-4 w-4" />
            Connect Group
          </button>
        </div>
      ) : (
        selectedGroup &&
        overview && (
          <>
            {/* Active Tagging Progress & Instant Controls — Shown ONLY while a tag job is running or paused */}
            {activeTasks.length > 0 && (
              <div className="space-y-3">
                {activeTasks.map((task) => {
                  const pct =
                    task.totalTargets > 0
                      ? Math.min(100, Math.round((task.taggedCount / task.totalTargets) * 100))
                      : 0;
                  const busy = controllingTaskId === task.id;
                  return (
                    <div
                      key={task.id}
                      className="rounded-2xl border-2 border-red-600 bg-white p-5 shadow-sm"
                    >
                      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2.5 text-xs font-bold uppercase tracking-wider">
                            <span
                              className={
                                task.status === 'running' ? 'text-red-600' : 'text-neutral-700'
                              }
                            >
                              {task.status === 'running' ? 'Tagging In Progress' : 'Tagging Paused'}
                            </span>
                            <span className="text-neutral-300">/</span>
                            <span className="text-neutral-600">
                              {task.groupTitle || selectedGroup.title}
                            </span>
                            <span className="text-neutral-300">/</span>
                            <span className="text-neutral-900">{task.tagType.toUpperCase()}</span>
                          </div>
                          <p className="text-sm font-semibold text-neutral-900">
                            {task.taggedCount} of {task.totalTargets} eligible members mentioned ({pct}%)
                            {task.skippedCount > 0 ? ` · ${task.skippedCount} skipped` : ''}
                            {task.failedCount > 0 ? ` · ${task.failedCount} failed` : ''}
                          </p>
                          {task.reasonMessage && (
                            <p className="text-xs text-neutral-500">Message: {task.reasonMessage}</p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {task.status === 'running' ? (
                            <button
                              onClick={() => void handleTaskAction(task.id, 'pause')}
                              disabled={busy}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-neutral-300 bg-white px-3.5 py-2 text-xs font-bold text-neutral-900 transition hover:bg-neutral-100 disabled:opacity-50"
                            >
                              {busy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Pause className="h-3.5 w-3.5" />
                              )}
                              Pause
                            </button>
                          ) : (
                            <button
                              onClick={() => void handleTaskAction(task.id, 'resume')}
                              disabled={busy}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-neutral-950 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-neutral-800 disabled:opacity-50"
                            >
                              {busy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Play className="h-3.5 w-3.5" />
                              )}
                              Resume (Zero Duplicates)
                            </button>
                          )}

                          <button
                            onClick={() => void handleTaskAction(task.id, 'stop')}
                            disabled={busy}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-red-700 disabled:opacity-50"
                          >
                            {busy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Square className="h-3.5 w-3.5" />
                            )}
                            Stop Immediately
                          </button>
                        </div>
                      </div>

                      <div className="mt-3.5 h-2 w-full overflow-hidden rounded-full bg-neutral-100">
                        <div
                          className="h-full bg-red-600 transition-all duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Main Member Tag Action Console */}
            <div className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm">
              <div className="flex flex-col gap-2 border-b border-neutral-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-lg font-black tracking-tight text-neutral-950">
                    Launch Telegram Mentions — {selectedGroup.title}
                  </h2>
                  <p className="text-xs text-neutral-500">
                    {overview.registry.eligibleCount} available eligible members · {overview.registry.adminCount} live admins · {overview.registry.optedOutCount} opted out (bots &amp; opted-out skipped automatically)
                  </p>
                </div>
                <span className="font-mono text-xs text-neutral-500">
                  Chat ID: {selectedGroup.telegramChatId}
                </span>
              </div>

              {/* Optional Announcement Text */}
              <div className="mt-4">
                <label
                  htmlFor="tag-announcement-input"
                  className="block text-xs font-bold uppercase tracking-wider text-neutral-700"
                >
                  Announcement Message (Optional)
                </label>
                <textarea
                  id="tag-announcement-input"
                  rows={2}
                  maxLength={400}
                  value={messageInput}
                  onChange={(e) => setMessageInput(e.target.value)}
                  placeholder="Write an optional message to include above the tagged members..."
                  className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-neutral-50 px-3.5 py-2.5 text-sm text-neutral-900 outline-none transition focus:border-red-600 focus:bg-white"
                />
                <div className="mt-1 flex items-center justify-between text-[11px] text-neutral-400">
                  <span>Empty uses the group default message (if configured).</span>
                  <span>{messageInput.length}/400</span>
                </div>
              </div>

              {/* Direct Tag Action Buttons */}
              <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <button
                  onClick={() => void handleStartTag('all')}
                  disabled={Boolean(launchingType) || Boolean(selectedActiveTask)}
                  className="flex items-center justify-between rounded-xl bg-red-600 px-4 py-3.5 text-left text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <div>
                    <div className="text-sm font-black">Tag All Eligible</div>
                    <div className="text-[11px] text-red-100">
                      /tagall · {overview.registry.eligibleCount} available (no cap)
                    </div>
                  </div>
                  {launchingType === 'all' ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <Users className="h-5 w-5" />
                  )}
                </button>

                <button
                  onClick={() => void handleStartTag('admins')}
                  disabled={Boolean(launchingType) || Boolean(selectedActiveTask)}
                  className="flex items-center justify-between rounded-xl bg-neutral-950 px-4 py-3.5 text-left text-white transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <div>
                    <div className="text-sm font-black">Tag Admins</div>
                    <div className="text-[11px] text-neutral-400">
                      /tagadmins · /admintag ({overview.registry.adminCount})
                    </div>
                  </div>
                  {launchingType === 'admins' ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <Shield className="h-5 w-5 text-red-500" />
                  )}
                </button>

                <button
                  onClick={() => void handleStartTag('owner')}
                  disabled={Boolean(launchingType) || Boolean(selectedActiveTask)}
                  className="flex items-center justify-between rounded-xl border border-neutral-300 bg-white px-4 py-3.5 text-left text-neutral-950 transition hover:border-neutral-900 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <div>
                    <div className="text-sm font-black">Tag Owner</div>
                    <div className="text-[11px] text-neutral-500">/ownertag · Group creator</div>
                  </div>
                  {launchingType === 'owner' ? (
                    <Loader2 className="h-5 w-5 animate-spin text-red-600" />
                  ) : (
                    <Crown className="h-5 w-5 text-red-600" />
                  )}
                </button>

                <button
                  onClick={() => {
                    if (selectedActiveTask) {
                      void handleTaskAction(selectedActiveTask.id, 'stop');
                    }
                  }}
                  disabled={!selectedActiveTask || controllingTaskId !== null}
                  className="flex items-center justify-between rounded-xl border-2 border-red-600 bg-red-50 px-4 py-3.5 text-left text-red-700 transition hover:bg-red-600 hover:text-white disabled:cursor-not-allowed disabled:border-neutral-200 disabled:bg-neutral-50 disabled:text-neutral-400"
                >
                  <div>
                    <div className="text-sm font-black">Stop Tagging</div>
                    <div className="text-[11px] opacity-80">
                      {selectedActiveTask ? '/tagstop · Active now' : '/tagstop · Idle'}
                    </div>
                  </div>
                  <Square className="h-5 w-5" />
                </button>
              </div>

              {/* Honest Telegram Bot API Transparency Note */}
              <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-neutral-200 bg-neutral-50 px-4 py-3 text-xs text-neutral-600">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" />
                <p>
                  <strong className="text-neutral-900">Telegram Bot API Transparency:</strong> Standard Telegram bots do not have a method to list silent members who have never interacted. This engine tags <strong>100% of live administrators plus all observed participating members</strong> with no arbitrary cap, automatic protective cooldown every 15 batches, Telegram 429 FloodWait retry &amp; auto-resume, zero duplicate mentions, and never fake-tags unseen users.
                </p>
              </div>
            </div>

            {/* Telegram Group Commands Reference */}
            <div className="rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm">
              <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-neutral-900">
                <Terminal className="h-4 w-4 text-red-600" />
                Telegram Group Tag Commands (Main Bot &amp; Clone Bots)
              </div>
              <div className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
                {TELEGRAM_TAG_COMMANDS.map((item) => (
                  <div
                    key={item.cmd}
                    className="flex items-baseline gap-2 border-b border-neutral-100 py-1.5 text-xs"
                  >
                    <code className="font-mono font-bold text-red-600">{item.cmd}</code>
                    <span className="text-neutral-600">{item.desc}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Settings & Opt-Out Management (No Tracking Dashboard, No History, No Logs) */}
            <div className="rounded-2xl border border-neutral-200 bg-white shadow-sm">
              <div className="flex border-b border-neutral-200 px-5 pt-3">
                <button
                  onClick={() => setActiveTab('settings')}
                  className={`inline-flex items-center gap-2 border-b-2 px-4 py-2.5 text-xs font-black uppercase tracking-wider transition ${
                    activeTab === 'settings'
                      ? 'border-red-600 text-red-600'
                      : 'border-transparent text-neutral-500 hover:text-neutral-900'
                  }`}
                >
                  <Settings className="h-3.5 w-3.5" />
                  Batch &amp; Rate-Limit Settings
                </button>
                <button
                  onClick={() => setActiveTab('eligibility')}
                  className={`inline-flex items-center gap-2 border-b-2 px-4 py-2.5 text-xs font-black uppercase tracking-wider transition ${
                    activeTab === 'eligibility'
                      ? 'border-red-600 text-red-600'
                      : 'border-transparent text-neutral-500 hover:text-neutral-900'
                  }`}
                >
                  <UserMinus className="h-3.5 w-3.5" />
                  Opt-Out &amp; Eligibility ({overview.registry.eligibleCount} eligible · {overview.registry.optedOutCount} opted out)
                </button>
              </div>

              <div className="p-6">
                {activeTab === 'settings' ? (
                  <form onSubmit={(e) => void handleSaveSettings(e)} className="space-y-4">
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                      <div>
                        <label
                          htmlFor="tag-batch-size"
                          className="block text-xs font-bold uppercase tracking-wider text-neutral-700"
                        >
                          Members Per Batch (1–10)
                        </label>
                        <input
                          id="tag-batch-size"
                          type="number"
                          min={1}
                          max={10}
                          value={batchSize}
                          onChange={(e) => setBatchSize(Number(e.target.value))}
                          className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-neutral-50 px-3.5 py-2 text-sm font-semibold text-neutral-900 outline-none focus:border-red-600 focus:bg-white"
                        />
                        <p className="mt-1 text-[11px] text-neutral-500">
                          Recommended: 5 mentions per message for safe Telegram delivery.
                        </p>
                      </div>

                      <div>
                        <label
                          htmlFor="tag-delay-ms"
                          className="block text-xs font-bold uppercase tracking-wider text-neutral-700"
                        >
                          Delay Between Batches (ms)
                        </label>
                        <input
                          id="tag-delay-ms"
                          type="number"
                          min={500}
                          max={10000}
                          step={100}
                          value={delayMs}
                          onChange={(e) => setDelayMs(Number(e.target.value))}
                          className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-neutral-50 px-3.5 py-2 text-sm font-semibold text-neutral-900 outline-none focus:border-red-600 focus:bg-white"
                        />
                        <p className="mt-1 text-[11px] text-neutral-500">
                          500–10000ms. Auto-cooldown pauses 6s every 15 batches automatically.
                        </p>
                      </div>

                      <div>
                        <label
                          htmlFor="tag-cooldown-sec"
                          className="block text-xs font-bold uppercase tracking-wider text-neutral-700"
                        >
                          Group Cooldown (Seconds)
                        </label>
                        <input
                          id="tag-cooldown-sec"
                          type="number"
                          min={10}
                          max={600}
                          value={cooldownSec}
                          onChange={(e) => setCooldownSec(Number(e.target.value))}
                          className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-neutral-50 px-3.5 py-2 text-sm font-semibold text-neutral-900 outline-none focus:border-red-600 focus:bg-white"
                        />
                        <p className="mt-1 text-[11px] text-neutral-500">
                          Minimum wait between completed tag runs (10–600s).
                        </p>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="tag-default-message"
                        className="block text-xs font-bold uppercase tracking-wider text-neutral-700"
                      >
                        Default Announcement Message (Optional)
                      </label>
                      <input
                        id="tag-default-message"
                        type="text"
                        maxLength={300}
                        value={defaultMessage}
                        onChange={(e) => setDefaultMessage(e.target.value)}
                        placeholder="Optional fallback message when /tagall is run without text"
                        className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-neutral-50 px-3.5 py-2 text-sm text-neutral-900 outline-none focus:border-red-600 focus:bg-white"
                      />
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={savingSettings}
                        className="inline-flex items-center gap-2 rounded-xl bg-neutral-950 px-5 py-2.5 text-xs font-bold uppercase tracking-wider text-white transition hover:bg-red-600 disabled:opacity-50"
                      >
                        {savingSettings ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Save className="h-3.5 w-3.5" />
                        )}
                        Save Settings
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="space-y-4">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
                      <input
                        type="text"
                        value={memberSearch}
                        onChange={(e) => setMemberSearch(e.target.value)}
                        placeholder="Search by name, @username, or Telegram ID to manage opt-out..."
                        className="w-full rounded-xl border border-neutral-300 bg-neutral-50 py-2.5 pl-10 pr-4 text-sm text-neutral-900 outline-none focus:border-red-600 focus:bg-white"
                      />
                    </div>

                    {filteredMembers.length === 0 ? (
                      <p className="py-6 text-center text-sm text-neutral-500">
                        No matching non-bot members found. Use Sync Live Admins or wait for members to participate in the group.
                      </p>
                    ) : (
                      <div className="max-h-[380px] divide-y divide-neutral-100 overflow-y-auto rounded-xl border border-neutral-200">
                        {filteredMembers.slice(0, 150).map((member) => {
                          const toggling = togglingOptOutId === member.telegramUserId;
                          return (
                            <div
                              key={member.id}
                              className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="truncate font-bold text-neutral-950">
                                    {member.firstName}
                                    {member.lastName ? ` ${member.lastName}` : ''}
                                  </span>
                                  {member.isAdmin && (
                                    <span className="text-[11px] font-bold uppercase tracking-wider text-red-600">
                                      Admin
                                    </span>
                                  )}
                                  {member.optedOut && (
                                    <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
                                      Opted Out
                                    </span>
                                  )}
                                </div>
                                <div className="truncate font-mono text-xs text-neutral-500">
                                  {member.username ? `@${member.username} · ` : ''}
                                  ID {member.telegramUserId}
                                </div>
                              </div>

                              <button
                                onClick={() => void handleToggleOptOut(member)}
                                disabled={toggling}
                                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition disabled:opacity-50 ${
                                  member.optedOut
                                    ? 'bg-neutral-950 text-white hover:bg-neutral-800'
                                    : 'border border-neutral-300 bg-white text-neutral-700 hover:border-red-600 hover:text-red-600'
                                }`}
                              >
                                {toggling ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : member.optedOut ? (
                                  <UserCheck className="h-3.5 w-3.5" />
                                ) : (
                                  <Ban className="h-3.5 w-3.5" />
                                )}
                                {member.optedOut ? 'Re-enable' : 'Opt Out'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {filteredMembers.length > 150 && (
                      <p className="text-xs text-neutral-500">
                        Showing first 150 matches out of {filteredMembers.length}. Narrow search to find a specific member (all {overview.registry.eligibleCount} eligible members are still included when running /tagall).
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </>
        )
      )}
    </div>
  );
};
