import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Award,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Download,
  Flag,
  HeartPulse,
  PinOff,
  Radio,
  RefreshCw,
  Save,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Target,
  Trophy,
  Unlink,
  Waves,
  XCircle,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type {
  GroupDetailResponse,
  GroupManagementResponse,
  LiveGroupExtrasPayload,
} from '../types/api';

interface GroupDetailPageProps {
  groupId: number;
  onBack: () => void;
  onOpenAllFree?: (groupId: number) => void;
  onSelectUser?: (telegramUserId: string) => void;
}

type DetailTab = 'overview' | 'management' | 'health' | 'report';

export const GroupDetailPage: React.FC<GroupDetailPageProps> = ({
  groupId,
  onBack,
  onOpenAllFree,
  onSelectUser,
}) => {
  const { user, getIdToken } = useAuth();
  const [tab, setTab] = useState<DetailTab>('overview');
  const [detail, setDetail] = useState<GroupDetailResponse | null>(null);
  const [mgmt, setMgmt] = useState<GroupManagementResponse | null>(null);
  const [extras, setExtras] = useState<LiveGroupExtrasPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Settings form state
  const [welcomeEnabled, setWelcomeEnabled] = useState(false);
  const [welcomeMessage, setWelcomeMessage] = useState('');
  const [goodbyeEnabled, setGoodbyeEnabled] = useState(false);
  const [goodbyeMessage, setGoodbyeMessage] = useState('');
  const [antiSpamEnabled, setAntiSpamEnabled] = useState(true);
  const [antiFloodEnabled, setAntiFloodEnabled] = useState(true);
  const [floodMaxMessages, setFloodMaxMessages] = useState(6);
  const [floodWindowSeconds, setFloodWindowSeconds] = useState(10);
  const [deleteFloodMessages, setDeleteFloodMessages] = useState(false);
  const [rulesText, setRulesText] = useState('');
  const [moderationLogEnabled, setModerationLogEnabled] = useState(true);
  const [countryCode, setCountryCode] = useState('');
  const [category, setCategory] = useState('General');

  // Report form state
  const [reportReason, setReportReason] = useState<
    'spam' | 'fake_activity' | 'abuse' | 'broken_bot' | 'other'
  >('spam');
  const [reportDetails, setReportDetails] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);
  const [dailyGoalInput, setDailyGoalInput] = useState(250);
  const [weeklyGoalInput, setWeeklyGoalInput] = useState(1500);
  const [savingGoals, setSavingGoals] = useState(false);
  const [quickBusyKey, setQuickBusyKey] = useState<string | null>(null);
  const [copiedQuickCmd, setCopiedQuickCmd] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = user ? await getIdToken() : null;
      const [detailRes, mgmtRes, extrasRes] = await Promise.all([
        apiRequest<GroupDetailResponse>(`/api/groups/${groupId}`),
        apiRequest<GroupManagementResponse>(`/api/groups/${groupId}/management`, { token }),
        apiRequest<LiveGroupExtrasPayload>(`/api/live/groups/${groupId}/extras`).catch(() => null),
      ]);
      setDetail(detailRes);
      setMgmt(mgmtRes);
      setExtras(extrasRes);

      setWelcomeEnabled(mgmtRes.settings.welcomeEnabled);
      setWelcomeMessage(mgmtRes.settings.welcomeMessage);
      setGoodbyeEnabled(mgmtRes.settings.goodbyeEnabled);
      setGoodbyeMessage(mgmtRes.settings.goodbyeMessage);
      setAntiSpamEnabled(mgmtRes.settings.antiSpamEnabled);
      setAntiFloodEnabled(mgmtRes.settings.antiFloodEnabled);
      setFloodMaxMessages(mgmtRes.settings.floodMaxMessages);
      setFloodWindowSeconds(mgmtRes.settings.floodWindowSeconds);
      setDeleteFloodMessages(mgmtRes.settings.deleteFloodMessages);
      setRulesText(mgmtRes.settings.rulesText);
      setModerationLogEnabled(mgmtRes.settings.moderationLogEnabled);
      setCountryCode(mgmtRes.countryCode || '');
      setCategory(mgmtRes.category || 'General');
      if (extrasRes?.studio) {
        setDailyGoalInput(extrasRes.studio.dailyGoal.target);
        setWeeklyGoalInput(extrasRes.studio.weeklyGoal.target);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load group details.');
    } finally {
      setLoading(false);
    }
  }, [groupId, user, getIdToken]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSync = async () => {
    if (!user) return;
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/groups/${groupId}/sync`, { method: 'POST', token });
      setNotice('Verified live group metadata, member count, and bot permissions from Telegram.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Telegram sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSavingSettings(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/groups/${groupId}/settings`, {
        method: 'PATCH',
        token,
        body: {
          welcomeEnabled,
          welcomeMessage,
          goodbyeEnabled,
          goodbyeMessage,
          antiSpamEnabled,
          antiFloodEnabled,
          floodMaxMessages,
          floodWindowSeconds,
          deleteFloodMessages,
          rulesText,
          moderationLogEnabled,
          countryCode: countryCode.trim().toUpperCase() || null,
          category,
        },
      });
      setNotice('Group management settings saved and applied.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save group settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleDisconnect = async () => {
    if (!user) return;
    setDisconnecting(true);
    setError(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/groups/${groupId}/disconnect`, { method: 'POST', token });
      setNotice('Group disconnected from active ranking and broadcasts.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disconnect group.');
    } finally {
      setDisconnecting(false);
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSubmittingReport(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/groups/${groupId}/report`, {
        method: 'POST',
        token,
        body: { reason: reportReason, details: reportDetails },
      });
      setReportDetails('');
      setNotice('Report submitted to platform moderators.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit report.');
    } finally {
      setSubmittingReport(false);
    }
  };

  const handleSaveGoals = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSavingGoals(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/live/groups/${groupId}/goals`, {
        method: 'PUT',
        token,
        body: { dailyTarget: Number(dailyGoalInput), weeklyTarget: Number(weeklyGoalInput) },
      });
      setNotice('Group Studio daily and weekly message goals saved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save Group Studio goals.');
    } finally {
      setSavingGoals(false);
    }
  };

  const handleQuickToggle = async (
    field: 'antiSpamEnabled' | 'antiFloodEnabled' | 'welcomeEnabled' | 'moderationLogEnabled',
    label: string
  ) => {
    if (!user || !mgmt?.canManage) return;
    const nextValue =
      field === 'antiSpamEnabled'
        ? !antiSpamEnabled
        : field === 'antiFloodEnabled'
          ? !antiFloodEnabled
          : field === 'welcomeEnabled'
            ? !welcomeEnabled
            : !moderationLogEnabled;

    setQuickBusyKey(field);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/groups/${groupId}/settings`, {
        method: 'PATCH',
        token,
        body: { [field]: nextValue },
      });
      if (field === 'antiSpamEnabled') setAntiSpamEnabled(nextValue);
      if (field === 'antiFloodEnabled') setAntiFloodEnabled(nextValue);
      if (field === 'welcomeEnabled') setWelcomeEnabled(nextValue);
      if (field === 'moderationLogEnabled') setModerationLogEnabled(nextValue);
      setNotice(`${label} turned ${nextValue ? 'ON' : 'OFF'} for this group.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to update ${label}.`);
    } finally {
      setQuickBusyKey(null);
    }
  };

  const handleCopyGroupCmd = async (cmd: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(cmd);
      }
    } catch {
      // Ignore clipboard permission failure
    }
    setCopiedQuickCmd(cmd);
    window.setTimeout(() => {
      setCopiedQuickCmd((curr) => (curr === cmd ? null : curr));
    }, 1500);
  };

  if (loading && !detail) {
    return <div className="h-64 animate-pulse rounded-xl border border-neutral-200 bg-white" />;
  }

  if (!detail || !mgmt) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-xs text-red-800">
        {error || 'Group not found.'}
        <div className="mt-3">
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white"
          >
            Back
          </button>
        </div>
      </div>
    );
  }

  const g = detail.group;
  const xpProgress = mgmt.xpInfo;

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-600 hover:text-red-600"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Groups
        </button>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={`/api/live/wrapped-2026/card.png?mode=group&groupId=${groupId}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
            >
              <Download className="h-3.5 w-3.5 text-red-600" />
              Wrapped 2026 PNG
            </a>
            {user && (
              <>
                <button
                  type="button"
                  onClick={handleSync}
                  disabled={syncing}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  Verify Connection
                </button>
                {mgmt.canManage && g.isActive && onOpenAllFree && (
                  <button
                    type="button"
                    onClick={() => onOpenAllFree(g.id)}
                    className="glass-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold whitespace-nowrap shrink-0"
                  >
                    <Crown className="h-3.5 w-3.5" />
                    ALL FREE Manager
                  </button>
                )}
                {mgmt.canManage && g.isActive && (
                  <button
                    type="button"
                    onClick={handleDisconnect}
                    disabled={disconnecting}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                  >
                    <Unlink className="h-3.5 w-3.5" />
                    Disconnect
                  </button>
                )}
              </>
            )}
          </div>
      </div>

      {/* Group Identity Card */}
      <section className="rounded-2xl border border-neutral-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono font-bold text-red-600 uppercase">
                {mgmt.trophyTier || 'contender'}
              </span>
              <span className="text-neutral-300">·</span>
              <span className="font-semibold text-neutral-600">{mgmt.category}</span>
              {mgmt.countryCode && (
                <>
                  <span className="text-neutral-300">·</span>
                  <span className="font-mono text-neutral-600">{mgmt.countryCode}</span>
                </>
              )}
              <span className="text-neutral-300">·</span>
              <span className={g.isActive ? 'font-semibold text-emerald-700' : 'font-semibold text-red-700'}>
                {g.isActive ? `Active (${g.botStatus})` : 'Disconnected'}
              </span>
            </div>
            <h1 className="mt-1 font-display text-2xl font-bold text-neutral-900">{g.title}</h1>
            <p className="mt-0.5 font-mono text-xs text-neutral-500">
              {g.username ? `@${g.username} · ` : ''}
              {g.telegramChatId}
            </p>
            {g.description && (
              <p className="mt-2 max-w-2xl text-xs leading-relaxed text-neutral-600">
                {g.description}
              </p>
            )}
          </div>

          <div className="grid grid-cols-3 gap-4 border-t border-neutral-100 pt-4 lg:border-t-0 lg:pt-0">
            <div>
              <p className="text-[11px] font-medium text-neutral-500">Global Rank</p>
              <p className="font-display text-2xl font-bold text-red-600 tabular-nums">
                {g.allTimeRank ? `#${g.allTimeRank}` : '—'}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-neutral-500">All-Time Score</p>
              <p className="font-display text-2xl font-bold text-neutral-900 tabular-nums">
                {g.allTimeScore.toFixed(1)}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-neutral-500">Members</p>
              <p className="font-display text-2xl font-bold text-neutral-900 tabular-nums">
                {g.memberCount.toLocaleString()}
              </p>
            </div>
          </div>
        </div>

        {/* XP & Level Progress */}
        <div className="mt-5 border-t border-neutral-100 pt-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-neutral-800">
              Level {xpProgress.level} · {xpProgress.xp.toLocaleString()} XP
            </span>
            <span className="font-mono text-neutral-500 tabular-nums">
              Next Level at {xpProgress.nextLevelXp.toLocaleString()} XP ({xpProgress.levelProgressPct}%)
            </span>
          </div>
          <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-neutral-100">
            <div
              className="h-full rounded-full bg-red-600 transition-all"
              style={{ width: `${Math.min(100, Math.max(2, xpProgress.levelProgressPct))}%` }}
            />
          </div>
        </div>
      </section>

      {/* Live Group Quick Moderation & Ranking Actions */}
      {mgmt.canManage && g.isActive && (
        <section className="rounded-xl border border-neutral-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-neutral-900">
              <SlidersHorizontal className="h-3.5 w-3.5 text-red-600" />
              Live Group Quick Actions
            </span>
            <span className="font-mono text-[10px] font-semibold text-neutral-500 uppercase">
              Instant DB Toggle &amp; Telegram Commands
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={quickBusyKey !== null}
              onClick={() => void handleQuickToggle('antiSpamEnabled', 'Anti-Spam Filter')}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                antiSpamEnabled
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : 'border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100'
              }`}
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              Anti-Spam: {antiSpamEnabled ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              disabled={quickBusyKey !== null}
              onClick={() => void handleQuickToggle('antiFloodEnabled', 'Anti-Flood Guard')}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                antiFloodEnabled
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : 'border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100'
              }`}
            >
              <Waves className="h-3.5 w-3.5" />
              Anti-Flood: {antiFloodEnabled ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              disabled={quickBusyKey !== null}
              onClick={() => void handleQuickToggle('welcomeEnabled', 'Welcome Greeting')}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                welcomeEnabled
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : 'border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Welcome: {welcomeEnabled ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              onClick={() => setTab('management')}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-100"
            >
              <Settings2 className="h-3.5 w-3.5" />
              Full Settings
            </button>
            {(['/ranksetup', '/nsfw on', '/unpinall', '/leaderboard'] as const).map((cmd) => (
              <button
                key={cmd}
                type="button"
                onClick={() => void handleCopyGroupCmd(cmd)}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 font-mono text-[11px] font-semibold text-neutral-800 hover:bg-neutral-50"
              >
                {cmd === '/unpinall' ? (
                  <PinOff className="h-3 w-3 text-red-600" />
                ) : copiedQuickCmd === cmd ? (
                  <Check className="h-3 w-3 text-emerald-600" />
                ) : (
                  <Copy className="h-3 w-3 text-neutral-500" />
                )}
                <span>{copiedQuickCmd === cmd ? `${cmd} Copied` : cmd}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          {notice}
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 rounded-xl border border-neutral-200 bg-white p-1.5">
        {(
          [
            { id: 'overview', label: 'Overview & Charts', icon: Activity },
            { id: 'management', label: 'Group Management', icon: Settings2 },
            { id: 'health', label: `Health (${mgmt.health.score}%) & Logs`, icon: HeartPulse },
            { id: 'report', label: 'Report Group', icon: Flag },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                tab === t.id
                  ? 'bg-red-600 text-white shadow-xs'
                  : 'text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Overview & Charts */}
      {tab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <p className="text-[11px] font-semibold text-neutral-500">Daily Rank</p>
              <p className="mt-1 font-display text-xl font-bold text-neutral-900 tabular-nums">
                {detail.currentRanks.daily ? `#${detail.currentRanks.daily}` : '—'}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-neutral-500 tabular-nums">
                {(detail.periodScores.daily?.messageCount ?? 0).toLocaleString()} msgs today
              </p>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <p className="text-[11px] font-semibold text-neutral-500">Weekly Activity</p>
              <p className="mt-1 font-display text-xl font-bold text-neutral-900 tabular-nums">
                {detail.currentRanks.weekly ? `#${detail.currentRanks.weekly}` : '—'}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-neutral-500 tabular-nums">
                {(detail.periodScores.weekly?.messageCount ?? 0).toLocaleString()} msgs this week
              </p>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <p className="text-[11px] font-semibold text-neutral-500">Monthly Rank</p>
              <p className="mt-1 font-display text-xl font-bold text-neutral-900 tabular-nums">
                {detail.currentRanks.monthly ? `#${detail.currentRanks.monthly}` : '—'}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-neutral-500 tabular-nums">
                {(detail.periodScores.monthly?.messageCount ?? 0).toLocaleString()} msgs this month
              </p>
            </div>
            <div className="rounded-xl border border-neutral-200 bg-white p-4">
              <p className="text-[11px] font-semibold text-neutral-500">Verified Joins / Leaves</p>
              <p className="mt-1 font-display text-xl font-bold text-neutral-900 tabular-nums">
                +{g.totalVerifiedJoins} / -{g.totalVerifiedLeaves}
              </p>
            </div>
          </div>

          {/* Group Studio: Goals, Leader Comparison & Channel Ecosystem */}
          {extras?.studio && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {/* Studio Goals */}
              <div className="rounded-xl border border-neutral-200 bg-white p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-neutral-900">
                    <Target className="h-4 w-4 text-red-600" />
                    Group Studio Goals
                  </span>
                  <span className="font-mono text-[10px] text-neutral-500 uppercase">Milestones</span>
                </div>
                <div className="space-y-2.5 text-xs tabular-nums">
                  <div>
                    <div className="flex justify-between font-medium text-neutral-700">
                      <span>Daily Goal</span>
                      <span>
                        {extras.studio.dailyGoal.current.toLocaleString()} /{' '}
                        {extras.studio.dailyGoal.target.toLocaleString()} ({extras.studio.dailyGoal.progressPct}%)
                      </span>
                    </div>
                    <div className="mt-1 h-2 w-full rounded-full bg-neutral-100 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-red-600"
                        style={{ width: `${Math.min(100, extras.studio.dailyGoal.progressPct)}%` }}
                      />
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between font-medium text-neutral-700">
                      <span>Weekly Goal</span>
                      <span>
                        {extras.studio.weeklyGoal.current.toLocaleString()} /{' '}
                        {extras.studio.weeklyGoal.target.toLocaleString()} ({extras.studio.weeklyGoal.progressPct}%)
                      </span>
                    </div>
                    <div className="mt-1 h-2 w-full rounded-full bg-neutral-100 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-amber-500"
                        style={{ width: `${Math.min(100, extras.studio.weeklyGoal.progressPct)}%` }}
                      />
                    </div>
                  </div>
                </div>
                {mgmt.canManage && (
                  <form onSubmit={handleSaveGoals} className="grid grid-cols-3 gap-2 border-t border-neutral-100 pt-3">
                    <input
                      type="number"
                      min={10}
                      max={500000}
                      value={dailyGoalInput}
                      onChange={(e) => setDailyGoalInput(Number(e.target.value))}
                      title="Daily target"
                      className="rounded-lg border border-neutral-300 px-2 py-1 font-mono text-xs"
                    />
                    <input
                      type="number"
                      min={50}
                      max={2000000}
                      value={weeklyGoalInput}
                      onChange={(e) => setWeeklyGoalInput(Number(e.target.value))}
                      title="Weekly target"
                      className="rounded-lg border border-neutral-300 px-2 py-1 font-mono text-xs"
                    />
                    <button
                      type="submit"
                      disabled={savingGoals}
                      className="rounded-lg bg-red-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      {savingGoals ? 'Saving…' : 'Set Goals'}
                    </button>
                  </form>
                )}
              </div>

              {/* Group vs Global #1 Leader Comparison */}
              <div className="rounded-xl border border-neutral-200 bg-white p-5 space-y-2.5 tabular-nums">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-neutral-900">
                    <Trophy className="h-4 w-4 text-amber-500" />
                    Benchmark vs Global #1
                  </span>
                  <span className="font-mono text-[10px] text-neutral-500 uppercase">Comparison</span>
                </div>
                {extras.studio.comparisonVsLeader ? (
                  <div className="space-y-1.5 text-xs text-neutral-700">
                    <p className="font-semibold text-neutral-900 truncate">
                      #1 · {extras.studio.comparisonVsLeader.leaderTitle}
                    </p>
                    <p className="font-mono text-[11px] text-neutral-500">
                      Leader Score: {extras.studio.comparisonVsLeader.leaderScore.toFixed(1)} ·{' '}
                      {extras.studio.comparisonVsLeader.leaderMembers.toLocaleString()} members
                    </p>
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div className="rounded-lg bg-neutral-50 p-2 border border-neutral-100">
                        <p className="text-[10px] text-neutral-500">Score Gap</p>
                        <p className="font-mono font-bold text-red-600">
                          {extras.studio.comparisonVsLeader.scoreGap.toLocaleString()} pts
                        </p>
                      </div>
                      <div className="rounded-lg bg-neutral-50 p-2 border border-neutral-100">
                        <p className="text-[10px] text-neutral-500">Member Gap</p>
                        <p className="font-mono font-bold text-neutral-900">
                          {extras.studio.comparisonVsLeader.memberGap.toLocaleString()}
                        </p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-neutral-500">You are benchmarking at the top of the global standings.</p>
                )}
              </div>

              {/* Connected Channel Ecosystem */}
              <div className="rounded-xl border border-neutral-200 bg-white p-5 space-y-2.5 tabular-nums">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-neutral-900">
                    <Radio className="h-4 w-4 text-emerald-600" />
                    Channel Ecosystem Stats
                  </span>
                  <span className="font-mono text-[10px] text-neutral-500 uppercase">Network</span>
                </div>
                <div className="grid grid-cols-3 gap-2 pt-1 text-center">
                  <div className="rounded-lg bg-neutral-50 p-2.5 border border-neutral-100">
                    <p className="text-[10px] text-neutral-500">Active</p>
                    <p className="font-display text-lg font-bold text-emerald-700">
                      {extras.studio.channelEcosystem.activeChannels}
                    </p>
                  </div>
                  <div className="rounded-lg bg-neutral-50 p-2.5 border border-neutral-100">
                    <p className="text-[10px] text-neutral-500">Total</p>
                    <p className="font-display text-lg font-bold text-neutral-900">
                      {extras.studio.channelEcosystem.totalChannels}
                    </p>
                  </div>
                  <div className="rounded-lg bg-neutral-50 p-2.5 border border-neutral-100">
                    <p className="text-[10px] text-neutral-500">Reach</p>
                    <p className="font-display text-lg font-bold text-red-600">
                      {extras.studio.channelEcosystem.totalSubscribers.toLocaleString()}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Available Bot Features & Top 25 Group Members */}
          {extras && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="rounded-xl border border-neutral-200 bg-white p-5 lg:col-span-7">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h2 className="font-display text-base font-bold text-neutral-900">
                    Top 25 Members in Group ({extras.topMembers.length})
                  </h2>
                  <span className="font-mono text-[11px] text-neutral-500">
                    Click member for profile
                  </span>
                </div>
                {extras.topMembers.length === 0 ? (
                  <p className="text-xs text-neutral-500">
                    No active human members recorded for this group yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-neutral-200 text-[11px] text-neutral-500 uppercase">
                          <th className="py-2 pr-2">#</th>
                          <th className="px-2 py-2">Member</th>
                          <th className="px-2 py-2 text-right">Msgs</th>
                          <th className="px-2 py-2 text-right">Level</th>
                          <th className="py-2 pl-2 text-right">Points</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-neutral-100 tabular-nums">
                        {extras.topMembers.map((m) => (
                          <tr
                            key={m.telegramUserId}
                            onClick={() => onSelectUser?.(m.telegramUserId)}
                            className={onSelectUser ? 'cursor-pointer hover:bg-white/[0.04]' : ''}
                          >
                            <td className="py-2 pr-2 font-mono font-bold text-red-600">
                              #{m.rankInGroup}
                            </td>
                            <td className="px-2 py-2">
                              <p className="font-semibold text-neutral-900">{m.displayName}</p>
                              <p className="font-mono text-[10px] text-neutral-500">
                                {m.username ? `@${m.username}` : `ID: ${m.telegramUserId}`}
                              </p>
                            </td>
                            <td className="px-2 py-2 text-right font-mono">
                              {m.messages.toLocaleString()}
                            </td>
                            <td className="px-2 py-2 text-right font-mono">Lv.{m.level}</td>
                            <td className="py-2 pl-2 text-right font-mono font-semibold text-red-600">
                              {m.rankingPoints.toLocaleString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-neutral-200 bg-white p-5 lg:col-span-5">
                <h2 className="mb-3 font-display text-base font-bold text-neutral-900">
                  Available Bot Features
                </h2>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
                  {extras.enabledFeatures.map((feat) => (
                    <div
                      key={feat.key}
                      className="flex items-center justify-between rounded-lg border border-neutral-200 px-3 py-2 text-xs"
                    >
                      <span className="font-medium text-neutral-800">{feat.label}</span>
                      <span
                        className={`font-mono text-[11px] font-bold ${
                          feat.enabled ? 'text-emerald-700' : 'text-neutral-500'
                        }`}
                      >
                        {feat.enabled ? 'Enabled' : 'Inactive'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Achievement Badges */}
          <div className="rounded-xl border border-neutral-200 bg-white p-5">
            <div className="mb-3 flex items-center gap-2">
              <Award className="h-4.5 w-4.5 text-red-600" />
              <h2 className="font-display text-base font-bold text-neutral-900">
                Verified Achievement Badges ({mgmt.achievements.length})
              </h2>
            </div>
            {mgmt.achievements.length === 0 ? (
              <p className="text-xs text-neutral-500">
                No milestone badges unlocked yet. Badges unlock automatically from verified Telegram metrics.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {mgmt.achievements.map((b) => (
                  <div key={b.id} className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-xs text-neutral-900">{b.title}</span>
                      <span className="font-mono text-[10px] font-bold text-red-600 uppercase">
                        {b.tier}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-neutral-600">{b.description}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Daily Score Trend */}
          <div className="rounded-xl border border-neutral-200 bg-white p-5">
            <h2 className="mb-4 font-display text-base font-bold text-neutral-900">
              Daily Verified Score & Activity Trend
            </h2>
            {detail.dailyHistory.length === 0 ? (
              <p className="py-8 text-center text-xs text-neutral-500">
                No daily score history captured yet. Scores populate automatically as verified Telegram messages and joins arrive.
              </p>
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={detail.dailyHistory}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Area
                      type="monotone"
                      dataKey="totalScore"
                      name="Score"
                      stroke="#DC2626"
                      fill="#FEE2E2"
                      strokeWidth={2}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Recent Activity Events */}
          <div className="rounded-xl border border-neutral-200 bg-white p-5">
            <h2 className="mb-3 font-display text-base font-bold text-neutral-900">
              Recent Verified Telegram Events
            </h2>
            {detail.recentEvents.length === 0 ? (
              <p className="text-xs text-neutral-500">No verified events logged yet for this group.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-neutral-200 text-[11px] text-neutral-500 uppercase">
                      <th className="py-2 pr-3">Type</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2 text-right">Points</th>
                      <th className="px-3 py-2 text-right">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100 tabular-nums">
                    {detail.recentEvents.slice(0, 15).map((ev) => (
                      <tr key={ev.id}>
                        <td className="py-2 pr-3 font-mono font-semibold text-neutral-800">
                          {ev.eventType}
                        </td>
                        <td className="px-3 py-2">
                          {ev.isAccepted ? (
                            <span className="font-semibold text-emerald-700">Accepted</span>
                          ) : (
                            <span className="font-semibold text-red-700">
                              Rejected ({ev.rejectionReason || 'rule'})
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold">
                          +{ev.pointsAwarded.toFixed(2)}
                        </td>
                        <td className="px-3 py-2 text-right text-neutral-500">
                          {new Date(ev.eventTimestamp).toLocaleString()}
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

      {/* TAB 2: Group Management */}
      {tab === 'management' && (
        <form onSubmit={handleSaveSettings} className="space-y-6 rounded-xl border border-neutral-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200 pb-4">
            <div>
              <h2 className="font-display text-base font-bold text-neutral-900">
                Live Telegram Group Management
              </h2>
              <p className="text-xs text-neutral-500">
                Controls live Welcome/Goodbye greetings, Anti-Spam, Anti-Flood, /rules bot command, and ranking metadata.
              </p>
            </div>
            {!mgmt.canManage && (
              <span className="text-xs font-semibold text-amber-700">
                Read-only · Only the group owner or an admin can edit settings.
              </span>
            )}
          </div>

          <fieldset disabled={!mgmt.canManage || savingSettings} className="space-y-5">
            {/* Country & Category */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-neutral-700">
                  Country Code (ISO 2-letter, e.g. IN, US)
                </label>
                <input
                  type="text"
                  maxLength={2}
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value.toUpperCase())}
                  placeholder="IN"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-sm uppercase focus:border-red-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-neutral-700">Category</label>
                <input
                  type="text"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
                />
              </div>
            </div>

            {/* Welcome & Goodbye */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-lg border border-neutral-200 p-4">
                <label className="flex items-center justify-between text-xs font-bold text-neutral-900">
                  <span>Welcome Message on Member Join</span>
                  <input
                    type="checkbox"
                    checked={welcomeEnabled}
                    onChange={(e) => setWelcomeEnabled(e.target.checked)}
                    className="h-4 w-4 accent-red-600"
                  />
                </label>
                <p className="mt-1 text-[11px] text-neutral-500">
                  Placeholders: {'{user}'}, {'{group}'}
                </p>
                <textarea
                  rows={3}
                  value={welcomeMessage}
                  onChange={(e) => setWelcomeMessage(e.target.value)}
                  className="mt-2 w-full rounded-lg border border-neutral-300 p-2.5 text-xs focus:border-red-600 focus:outline-none"
                />
              </div>

              <div className="rounded-lg border border-neutral-200 p-4">
                <label className="flex items-center justify-between text-xs font-bold text-neutral-900">
                  <span>Goodbye Message on Member Leave</span>
                  <input
                    type="checkbox"
                    checked={goodbyeEnabled}
                    onChange={(e) => setGoodbyeEnabled(e.target.checked)}
                    className="h-4 w-4 accent-red-600"
                  />
                </label>
                <p className="mt-1 text-[11px] text-neutral-500">
                  Placeholders: {'{user}'}, {'{group}'}
                </p>
                <textarea
                  rows={3}
                  value={goodbyeMessage}
                  onChange={(e) => setGoodbyeMessage(e.target.value)}
                  className="mt-2 w-full rounded-lg border border-neutral-300 p-2.5 text-xs focus:border-red-600 focus:outline-none"
                />
              </div>
            </div>

            {/* Anti-Spam & Anti-Flood */}
            <div className="rounded-lg border border-neutral-200 p-4 space-y-3">
              <p className="text-xs font-bold text-neutral-900">Anti-Spam & Anti-Flood Protection</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="flex items-center gap-2 text-xs font-medium text-neutral-700">
                  <input
                    type="checkbox"
                    checked={antiSpamEnabled}
                    onChange={(e) => setAntiSpamEnabled(e.target.checked)}
                    className="h-4 w-4 accent-red-600"
                  />
                  Anti-Spam Score Filter
                </label>
                <label className="flex items-center gap-2 text-xs font-medium text-neutral-700">
                  <input
                    type="checkbox"
                    checked={antiFloodEnabled}
                    onChange={(e) => setAntiFloodEnabled(e.target.checked)}
                    className="h-4 w-4 accent-red-600"
                  />
                  Anti-Flood Protection
                </label>
                <label className="flex items-center gap-2 text-xs font-medium text-neutral-700">
                  <input
                    type="checkbox"
                    checked={deleteFloodMessages}
                    onChange={(e) => setDeleteFloodMessages(e.target.checked)}
                    className="h-4 w-4 accent-red-600"
                  />
                  Auto-Delete Flood (needs Delete perm)
                </label>
              </div>
              <div className="grid grid-cols-2 gap-4 sm:max-w-md">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-neutral-600">
                    Max Messages per Window
                  </label>
                  <input
                    type="number"
                    min={2}
                    max={30}
                    value={floodMaxMessages}
                    onChange={(e) => setFloodMaxMessages(Number(e.target.value))}
                    className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-neutral-600">
                    Window (seconds)
                  </label>
                  <input
                    type="number"
                    min={3}
                    max={120}
                    value={floodWindowSeconds}
                    onChange={(e) => setFloodWindowSeconds(Number(e.target.value))}
                    className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>
            </div>

            {/* Group Rules (/rules) */}
            <div>
              <label className="mb-1 block text-xs font-bold text-neutral-900">
                Group Rules (Served live via /rules command in Telegram)
              </label>
              <textarea
                rows={4}
                value={rulesText}
                onChange={(e) => setRulesText(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 p-3 text-xs leading-relaxed focus:border-red-600 focus:outline-none"
              />
            </div>

            <label className="flex items-center gap-2 text-xs font-medium text-neutral-700">
              <input
                type="checkbox"
                checked={moderationLogEnabled}
                onChange={(e) => setModerationLogEnabled(e.target.checked)}
                className="h-4 w-4 accent-red-600"
              />
              Record Moderation & Settings Audit Logs
            </label>

            {mgmt.canManage && (
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingSettings ? 'Saving…' : 'Save Management Settings'}
                </button>
              </div>
            )}
          </fieldset>
        </form>
      )}

      {/* TAB 3: Group Health & Admin Logs */}
      {tab === 'health' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-neutral-200 bg-white p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 pb-4">
              <div>
                <h2 className="font-display text-base font-bold text-neutral-900">
                  Group Health Checker
                </h2>
                <p className="text-xs text-neutral-500">
                  Real-time audit of Telegram bot permissions, verification status, moderation readiness, and recent activity.
                </p>
              </div>
              <div className="text-right">
                <p className="font-display text-2xl font-bold text-neutral-900 tabular-nums">
                  {mgmt.health.score}%
                </p>
                <p
                  className={`text-xs font-bold uppercase ${
                    mgmt.health.status === 'healthy'
                      ? 'text-emerald-700'
                      : mgmt.health.status === 'warning'
                      ? 'text-amber-700'
                      : 'text-red-700'
                  }`}
                >
                  {mgmt.health.status}
                </p>
              </div>
            </div>

            <div className="mt-4 divide-y divide-neutral-100">
              {mgmt.health.checks.map((chk) => (
                <div key={chk.key} className="flex items-start justify-between gap-3 py-3 text-xs">
                  <div className="flex items-start gap-2.5">
                    {chk.passed ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                    ) : (
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                    )}
                    <div>
                      <p className="font-semibold text-neutral-900">{chk.label}</p>
                      <p className="text-neutral-500">{chk.detail}</p>
                    </div>
                  </div>
                  <span className={`font-mono text-[11px] font-bold ${chk.passed ? 'text-emerald-700' : 'text-red-700'}`}>
                    {chk.passed ? 'PASS' : 'CHECK'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-neutral-200 bg-white p-6">
            <div className="mb-3 flex items-center gap-2">
              <ShieldCheck className="h-4.5 w-4.5 text-red-600" />
              <h2 className="font-display text-base font-bold text-neutral-900">
                Group Admin & Moderation Logs
              </h2>
            </div>
            {mgmt.adminLogs.length === 0 ? (
              <p className="text-xs text-neutral-500">No admin actions logged for this group yet.</p>
            ) : (
              <div className="divide-y divide-neutral-100 text-xs">
                {mgmt.adminLogs.map((log) => (
                  <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div>
                      <span className="font-mono font-semibold text-neutral-900">{log.action}</span>
                      <span className="mx-2 text-neutral-300">·</span>
                      <span className="text-neutral-600">{log.actorEmail || 'system'}</span>
                    </div>
                    <span className="font-mono text-[11px] text-neutral-500">
                      {new Date(log.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Report Group */}
      {tab === 'report' && (
        <div className="rounded-xl border border-neutral-200 bg-white p-6">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4.5 w-4.5 text-red-600" />
            <h2 className="font-display text-base font-bold text-neutral-900">
              Report Group Issue or Rule Violation
            </h2>
          </div>
          <p className="mt-1 text-xs text-neutral-500">
            Reports are persisted in PostgreSQL and reviewed directly in the Admin Panel.
          </p>

          {!user ? (
            <p className="mt-4 text-xs font-medium text-red-700">
              Sign in to submit a verified report.
            </p>
          ) : (
            <form onSubmit={handleSubmitReport} className="mt-4 max-w-xl space-y-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-neutral-700">Reason</label>
                <select
                  value={reportReason}
                  onChange={(e) =>
                    setReportReason(
                      e.target.value as 'spam' | 'fake_activity' | 'abuse' | 'broken_bot' | 'other'
                    )
                  }
                  className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium"
                >
                  <option value="spam">Spam or Bot Flooding</option>
                  <option value="fake_activity">Suspected Score Manipulation</option>
                  <option value="abuse">Abusive or Prohibited Content</option>
                  <option value="broken_bot">Bot Permissions / Sync Issue</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-neutral-700">
                  Details (minimum 10 characters)
                </label>
                <textarea
                  rows={4}
                  required
                  minLength={10}
                  value={reportDetails}
                  onChange={(e) => setReportDetails(e.target.value)}
                  placeholder="Describe the issue clearly with timestamps or message details…"
                  className="w-full rounded-lg border border-neutral-300 p-3 text-xs focus:border-red-600 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={submittingReport}
                className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {submittingReport ? 'Submitting…' : 'Submit Report'}
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
};
