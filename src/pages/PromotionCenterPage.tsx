import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Megaphone,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Square,
  Trophy,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface RealBroadcastJob {
  id: number;
  title: string;
  targetType: string;
  status: string;
  messageText?: string | null;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  skippedCount?: number;
  createdAt: string;
}

interface RealPlatformMetrics {
  kpis: {
    totalMembers: number;
    trackedGroupMembers: number;
    totalTelegramUsers: number;
    dmEligibleUsers: number;
    totalGroups: number;
    activeGroups: number;
    totalChannels: number;
    activeChannels: number;
    totalChannelSubscribers: number;
    totalMessages: number;
    totalXp: number;
  };
  onlineStatus: {
    mainBotOnline: boolean;
    mainBotUsername: string | null;
    databaseHealthy: boolean;
  };
  broadcastStats: {
    totalJobs: number;
    runningJobs: number;
    completedJobs: number;
    totalSent: number;
    totalFailed: number;
    totalSkipped: number;
    recentJobs: RealBroadcastJob[];
  };
}

export const PromotionCenterPage: React.FC = () => {
  const { user, profile, getIdToken } = useAuth();
  const [metrics, setMetrics] = useState<RealPlatformMetrics | null>(null);
  const [jobs, setJobs] = useState<RealBroadcastJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyJobId, setBusyJobId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [showNewCamp, setShowNewCamp] = useState(false);
  const [title, setTitle] = useState('');
  const [messageText, setMessageText] = useState('');
  const [targetType, setTargetType] = useState<'group' | 'channel'>('group');
  const [dryRun, setDryRun] = useState(false);

  const loadLivePromotionData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = user ? await getIdToken() : null;
      const ultra = await apiRequest<RealPlatformMetrics>('/api/dashboard/ultra-metrics', {
        token,
      });
      setMetrics(ultra);

      if (user && token) {
        const jobsRes = await apiRequest<{ jobs?: RealBroadcastJob[] }>('/api/broadcast/jobs', {
          token,
        });
        setJobs(jobsRes.jobs ?? ultra.broadcastStats?.recentJobs ?? []);
      } else {
        setJobs(ultra.broadcastStats?.recentJobs ?? []);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load live promotion metrics from PostgreSQL.'
      );
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    loadLivePromotionData();
  }, [loadLivePromotionData]);

  const handleLaunchCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setError('Sign in with an authorized account to launch Telegram promotion broadcasts.');
      return;
    }
    if (!title.trim() || !messageText.trim()) return;

    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const created = await apiRequest<{ job?: RealBroadcastJob; message?: string }>(
        '/api/broadcast/jobs',
        {
          method: 'POST',
          token,
          body: {
            title: title.trim(),
            targetType,
            messageType: 'text',
            messageText: messageText.trim(),
            parseMode: 'HTML',
            dryRun,
          },
        }
      );
      setTitle('');
      setMessageText('');
      setShowNewCamp(false);
      setNotice(
        created.message ||
          `Campaign #${created.job?.id ?? ''} created and queued for real Telegram delivery.`
      );
      await loadLivePromotionData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create promotion campaign.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleJobAction = async (jobId: number, action: 'pause' | 'resume' | 'stop') => {
    if (!user) return;
    setBusyJobId(jobId);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/broadcast/jobs/${jobId}/${action}`, {
        method: 'POST',
        token,
      });
      setNotice(`Campaign #${jobId} updated (${action}).`);
      await loadLivePromotionData();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${action} campaign #${jobId}.`);
    } finally {
      setBusyJobId(null);
    }
  };

  const kpis = metrics?.kpis;
  const bStats = metrics?.broadcastStats;
  const botHandle = metrics?.onlineStatus?.mainBotUsername
    ? `@${metrics.onlineStatus.mainBotUsername}`
    : 'Bot Not Connected';

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <section className="glass-panel relative overflow-hidden rounded-3xl p-6 sm:p-8">
        <div className="relative flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div>
            <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
              KRISH GROUP RANKING PRO · {botHandle}
            </p>
            <h1 className="ultra-gradient-text mt-1 font-display text-2xl font-bold tracking-tight sm:text-3xl">
              Promotion &amp; Broadcast Command Center
            </h1>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-zinc-400">
              All metrics and campaign deliveries below are read directly from PostgreSQL and executed via the verified Telegram Bot API.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => loadLivePromotionData()}
              disabled={loading}
              className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => setShowNewCamp(true)}
              disabled={!user}
              title={!user ? 'Sign in to launch campaigns' : 'Create real broadcast campaign'}
              className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              New Campaign
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="font-bold underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Real Database KPI Cards */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
            <span>Verified Members</span>
            <Users className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums sm:text-3xl">
            {(kpis?.totalMembers ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
            {(kpis?.trackedGroupMembers ?? 0).toLocaleString()} indexed · {(kpis?.dmEligibleUsers ?? 0).toLocaleString()} DM users
          </p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
            <span>Active Groups</span>
            <Trophy className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums sm:text-3xl">
            {(kpis?.activeGroups ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
            {(kpis?.totalGroups ?? 0).toLocaleString()} total registered
          </p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
            <span>Active Channels</span>
            <Radio className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums sm:text-3xl">
            {(kpis?.activeChannels ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
            {(kpis?.totalChannelSubscribers ?? 0).toLocaleString()} subscribers
          </p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-zinc-400">
            <span>Real Deliveries</span>
            <Activity className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-emerald-400 tabular-nums sm:text-3xl">
            {(bStats?.totalSent ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
            {(bStats?.totalFailed ?? 0).toLocaleString()} failed · {(bStats?.totalJobs ?? 0).toLocaleString()} total jobs
          </p>
        </div>
      </section>

      {/* Real Broadcast & Promotion Campaigns Table */}
      <section className="glass-panel rounded-3xl p-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-bold text-white">
              <Megaphone className="h-4.5 w-4.5 text-amber-400" />
              Verified Promotion Campaigns
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Live status, recipient delivery counts, and Pause / Resume / Stop controls synced to PostgreSQL.
            </p>
          </div>
          <span className="font-mono text-xs font-semibold text-amber-300 tabular-nums">
            {bStats?.runningJobs ?? 0} running · {bStats?.completedJobs ?? 0} completed
          </span>
        </div>

        {loading && jobs.length === 0 ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-xl bg-white/5" />
            ))}
          </div>
        ) : jobs.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-amber-400/25 p-8 text-center">
            <p className="text-sm font-semibold text-white">No promotion campaigns recorded yet</p>
            <p className="mt-1 text-xs text-zinc-400">
              {user
                ? 'Click New Campaign above or run /gbroadcast or /cbroadcast in Telegram to send a verified broadcast.'
                : 'Sign in with an authorized account to launch and control promotion broadcasts.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-amber-400/12">
            {jobs.map((job) => {
              const isBusy = busyJobId === job.id;
              const canControl = Boolean(user && (profile?.role === 'admin' || user.uid));
              return (
                <div
                  key={job.id}
                  className="flex flex-col justify-between gap-4 py-4 md:flex-row md:items-center"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-3">
                      <h3 className="truncate text-sm font-bold text-white">
                        #{job.id} · {job.title}
                      </h3>
                      <span
                        className={`font-mono text-[11px] font-bold uppercase ${
                          job.status === 'completed'
                            ? 'text-emerald-400'
                            : job.status === 'running'
                              ? 'text-amber-400'
                              : job.status === 'paused'
                                ? 'text-amber-300'
                                : job.status === 'failed'
                                  ? 'text-rose-400'
                                  : 'text-zinc-400'
                        }`}
                      >
                        {job.status}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500 uppercase">
                        {job.targetType}
                      </span>
                    </div>
                    {job.messageText && (
                      <p className="line-clamp-2 font-mono text-xs text-zinc-300">
                        {job.messageText}
                      </p>
                    )}
                    <p className="font-mono text-[11px] text-zinc-400 tabular-nums">
                      Delivered: <strong className="text-emerald-400">{job.sentCount}</strong> /{' '}
                      {job.totalRecipients} · Failed:{' '}
                      <strong className="text-rose-400">{job.failedCount}</strong> · Created{' '}
                      {new Date(job.createdAt).toLocaleString()}
                    </p>
                  </div>

                  {canControl && (job.status === 'running' || job.status === 'paused') && (
                    <div className="flex shrink-0 items-center gap-2">
                      {job.status === 'running' ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleJobAction(job.id, 'pause')}
                          className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                        >
                          <Pause className="h-3.5 w-3.5 text-amber-400" />
                          Pause
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleJobAction(job.id, 'resume')}
                          className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                        >
                          <Play className="h-3.5 w-3.5 text-emerald-400" />
                          Resume
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleJobAction(job.id, 'stop')}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                      >
                        <Square className="h-3.5 w-3.5" />
                        Stop
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Launch Real Broadcast Campaign Modal */}
      {showNewCamp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="glass-panel w-full max-w-lg space-y-5 rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 font-display text-lg font-bold text-white">
                <Megaphone className="h-5 w-5 text-amber-400" />
                Launch Verified Broadcast Campaign
              </h3>
              <button
                type="button"
                onClick={() => setShowNewCamp(false)}
                className="text-sm font-bold text-zinc-400 hover:text-white"
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleLaunchCampaign} className="space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-semibold tracking-wider text-zinc-300 uppercase">
                  Campaign Title
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Weekly Community Update"
                  className="glass-input w-full rounded-xl px-4 py-2.5 text-sm"
                  required
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold tracking-wider text-zinc-300 uppercase">
                  Target Destination
                </label>
                <select
                  value={targetType}
                  onChange={(e) => setTargetType(e.target.value as 'group' | 'channel')}
                  className="glass-input w-full rounded-xl px-4 py-2.5 text-sm"
                >
                  <option value="group">Authorized Telegram Groups</option>
                  <option value="channel">Authorized Telegram Channels</option>
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold tracking-wider text-zinc-300 uppercase">
                  Message Content (Telegram HTML)
                </label>
                <textarea
                  value={messageText}
                  onChange={(e) => setMessageText(e.target.value)}
                  placeholder="Write your real announcement message..."
                  rows={4}
                  className="glass-input w-full rounded-xl px-4 py-2.5 font-mono text-xs"
                  required
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={dryRun}
                  onChange={(e) => setDryRun(e.target.checked)}
                  className="h-4 w-4 rounded accent-amber-400"
                />
                Dry-run validation only (verify recipients without sending messages)
              </label>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewCamp(false)}
                  className="glass-btn-secondary rounded-xl px-4 py-2 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="glass-btn-primary rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                >
                  {submitting ? 'Submitting...' : dryRun ? 'Validate Campaign' : 'Start Broadcast'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
