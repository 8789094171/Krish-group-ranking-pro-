import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  LogIn,
  Megaphone,
  Pause,
  Pin,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  Trash2,
  Upload,
  UserCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { IntegrationBanner } from '../components/IntegrationBanner';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type {
  BroadcastInlineButton,
  BroadcastJobRecord,
  BroadcastLogRecord,
  BroadcastOverviewResponse,
  BroadcastRecipientRecord,
  IntegrationStatus,
  MaintenanceModeState,
} from '../types/api';

interface BroadcastPageProps {
  integration: IntegrationStatus | null;
  maintenanceMode?: MaintenanceModeState;
  onNavigateAuth: () => void;
  onOpenConnect: (mode: 'group' | 'channel') => void;
}

interface JobDetailPayload {
  job: BroadcastJobRecord;
  recipients: BroadcastRecipientRecord[];
  logs: BroadcastLogRecord[];
}

export const BroadcastPage: React.FC<BroadcastPageProps> = ({
  integration,
  maintenanceMode,
  onNavigateAuth,
  onOpenConnect,
}) => {
  const { user, profile, getIdToken } = useAuth();
  const [targetType, setTargetType] = useState<'group' | 'channel' | 'user'>('group');
  const [overview, setOverview] = useState<BroadcastOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Composer state
  const [title, setTitle] = useState('');
  const [selectionMode, setSelectionMode] = useState<'all' | 'selected'>('all');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [messageType, setMessageType] = useState<'text' | 'photo' | 'video' | 'document'>('text');
  const [textContent, setTextContent] = useState('');
  const [mediaSource, setMediaSource] = useState<'file_id' | 'upload' | 'url' | null>(null);
  const [mediaRef, setMediaRef] = useState('');
  const [mediaFilename, setMediaFilename] = useState<string | null>(null);
  const [mediaMimeType, setMediaMimeType] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [buttons, setButtons] = useState<BroadcastInlineButton[]>([]);
  const [pinMessage, setPinMessage] = useState(false);
  const [dryRun, setDryRun] = useState(true);
  const [scheduledFor, setScheduledFor] = useState('');
  const [creating, setCreating] = useState(false);

  // Selected job inspector
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null);
  const [jobDetail, setJobDetail] = useState<JobDetailPayload | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<BroadcastOverviewResponse>('/api/broadcast/overview', { token });
      setOverview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Broadcast Center.');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  const loadJobDetail = useCallback(
    async (jobId: number) => {
      if (!user) return;
      try {
        const token = await getIdToken();
        const res = await apiRequest<JobDetailPayload>(`/api/broadcast/jobs/${jobId}`, { token });
        setJobDetail(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load broadcast job details.');
      }
    },
    [user, getIdToken]
  );

  useEffect(() => {
    if (user) loadOverview();
  }, [user, loadOverview]);

  useEffect(() => {
    if (selectedJobId) loadJobDetail(selectedJobId);
  }, [selectedJobId, loadJobDetail]);

  // Poll active running job automatically
  useEffect(() => {
    if (!selectedJobId || !jobDetail || jobDetail.job.status !== 'running') return;
    const timer = setInterval(() => {
      loadJobDetail(selectedJobId);
      loadOverview();
    }, 3000);
    return () => clearInterval(timer);
  }, [selectedJobId, jobDetail, loadJobDetail, loadOverview]);

  const handleFileUpload = async (file: File) => {
    if (!user || messageType === 'text') return;
    setUploading(true);
    setError(null);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected file.'));
        reader.readAsDataURL(file);
      });
      const token = await getIdToken();
      const res = await apiRequest<{
        mediaSource: 'upload';
        mediaRef: string;
        filename: string;
        mimeType: string;
      }>('/api/broadcast/upload', {
        method: 'POST',
        token,
        body: {
          mediaType: messageType,
          filename: file.name,
          mimeType: file.type || 'application/octet-stream',
          base64Data,
        },
      });
      setMediaSource('upload');
      setMediaRef(res.mediaRef);
      setMediaFilename(res.filename);
      setMediaMimeType(res.mimeType);
      setNotice(`Uploaded ${res.filename} for delivery.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Media upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const validButtons = buttons
        .filter((b) => b.text.trim() && b.url.trim())
        .map((b) => [{ text: b.text.trim(), url: b.url.trim() }]);

      const effectiveSelectionMode = targetType === 'user' ? 'all' : selectionMode;
      const defaultTitle =
        targetType === 'group'
          ? 'Group Broadcast'
          : targetType === 'channel'
            ? 'Channel Broadcast'
            : 'User Broadcast';

      const payload: Record<string, unknown> = {
        title: title.trim() || defaultTitle,
        targetType,
        selectionMode: effectiveSelectionMode,
        destinationIds: effectiveSelectionMode === 'selected' ? selectedIds : undefined,
        messageType,
        textContent: textContent.trim(),
        mediaSource: messageType === 'text' ? null : mediaSource || (mediaRef ? 'file_id' : null),
        mediaRef: messageType === 'text' ? null : mediaRef.trim() || null,
        mediaFilename,
        mediaMimeType,
        inlineButtons: validButtons.length > 0 ? validButtons : undefined,
        pinMessage: targetType === 'user' ? false : pinMessage,
        dryRun,
        scheduledFor: scheduledFor ? new Date(scheduledFor).toISOString() : null,
      };

      const res = await apiRequest<{ job: BroadcastJobRecord }>('/api/broadcast/jobs', {
        method: 'POST',
        token,
        body: payload,
      });

      const confirmRes = await apiRequest<{ ok: boolean; job: BroadcastJobRecord }>(
        `/api/broadcast/jobs/${res.job.id}/confirm`,
        {
          method: 'POST',
          token,
          body: { dryRun },
        }
      );

      setSelectedJobId(res.job.id);
      setNotice(
        confirmRes.job.status === 'scheduled'
          ? `Broadcast #${res.job.id} scheduled directly.`
          : dryRun
            ? `Dry-run #${res.job.id} started directly.`
            : `Broadcast #${res.job.id} started directly.`
      );
      await loadOverview();
      await loadJobDetail(res.job.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create broadcast job.');
    } finally {
      setCreating(false);
    }
  };

  const runJobAction = async (
    jobId: number,
    action: 'confirm' | 'pause' | 'resume' | 'stop' | 'cancel' | 'pin' | 'retry',
    body?: Record<string, unknown>
  ) => {
    if (!user) return;
    setActionBusy(`${jobId}:${action}`);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/broadcast/jobs/${jobId}/${action}`, {
        method: 'POST',
        token,
        body,
      });
      setNotice(`Broadcast #${jobId}: ${action} executed.`);
      await loadOverview();
      await loadJobDetail(jobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Broadcast ${action} failed.`);
    } finally {
      setActionBusy(null);
    }
  };

  const handleExportJobCsv = async (jobId: number) => {
    if (!user) return;
    const token = await getIdToken();
    const resp = await fetch(`/api/broadcast/jobs/${jobId}/export`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) return;
    const csv = await resp.text();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `broadcast-job-${jobId}-report.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleEmergencyStop = async () => {
    if (!user || profile?.role !== 'admin') return;
    setActionBusy('emergency');
    setError(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/admin/broadcast/emergency-stop', { method: 'POST', token });
      setNotice('Emergency Stop executed across all running broadcasts.');
      await loadOverview();
      if (selectedJobId) await loadJobDetail(selectedJobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Emergency stop failed.');
    } finally {
      setActionBusy(null);
    }
  };

  if (!user) {
    return (
      <div className="space-y-6">
        <IntegrationBanner integration={integration} maintenanceMode={maintenanceMode} />
        <div className="mx-auto max-w-lg rounded-2xl border border-white/10 bg-[#09090c] p-8 text-center text-white shadow-xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-red-500/40 bg-red-600/15 text-red-500">
            <Megaphone className="h-6 w-6" />
          </div>
          <h1 className="mt-4 font-display text-lg font-bold text-white">
            Authorized Telegram Broadcast Center
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-neutral-300">
            Sign in to broadcast text, media, and inline buttons strictly to your own connected Telegram groups, channels, and authorized bot users with dry-run validation, scheduling, delivery reports, and retry support.
          </p>
          <button
            type="button"
            onClick={onNavigateAuth}
            className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-red-700"
          >
            <LogIn className="h-3.5 w-3.5" />
            Sign In to Open Broadcast Center
          </button>
        </div>
      </div>
    );
  }

  const isAdmin = profile?.role === 'admin';
  const activeDestinations =
    targetType === 'group' ? overview?.groups || [] : overview?.channels || [];
  const eligibleTargetCount =
    targetType === 'user' ? (overview?.usersCount ?? 0) : activeDestinations.length;
  const filteredJobs = (overview?.jobs || []).filter((j) => j.targetType === targetType);

  const userJobsStats = {
    totalJobs: (overview?.jobs || []).filter((j) => j.targetType === 'user').length,
    sentDeliveries: (overview?.jobs || [])
      .filter((j) => j.targetType === 'user' && !j.dryRun)
      .reduce((acc, j) => acc + j.sentCount, 0),
    failedDeliveries: (overview?.jobs || [])
      .filter((j) => j.targetType === 'user')
      .reduce((acc, j) => acc + j.failedCount, 0),
    dryRunValidated: (overview?.jobs || [])
      .filter((j) => j.targetType === 'user' && j.dryRun)
      .reduce((acc, j) => acc + j.sentCount, 0),
  };

  const currentStats =
    targetType === 'group'
      ? overview?.stats.groups
      : targetType === 'channel'
        ? overview?.stats.channels
        : userJobsStats;

  return (
    <div className="space-y-6">
      <IntegrationBanner integration={integration} maintenanceMode={maintenanceMode} />

      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-white/10 bg-[#09090c] p-5 text-white shadow-xl">
        <div>
          <p className="font-mono text-xs font-bold tracking-wider text-red-500 uppercase">
            {isAdmin ? 'Platform Admin Broadcast Engine' : 'Authorized Owner Broadcast Center'}
          </p>
          <h1 className="mt-1 font-display text-2xl font-bold text-white">
            Real Telegram Broadcast Center
          </h1>
          <p className="mt-1 text-xs text-neutral-400">
            {isAdmin
              ? 'Real Telegram API delivery across verified groups, channels, and active bot users with rate-limit backoff.'
              : `Scoped strictly to your connected groups & channels · Daily quota: ${overview?.usedToday ?? 0}/${overview?.permissions?.dailyBroadcastLimit ?? 10}.`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {targetType !== 'user' && (
            <button
              type="button"
              onClick={() => onOpenConnect(targetType)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/45 bg-red-600/15 px-3 py-2 text-xs font-semibold text-red-200 transition hover:bg-red-600/30"
            >
              <Plus className="h-3.5 w-3.5" />
              Add {targetType === 'group' ? 'Group' : 'Channel'}
            </button>
          )}
          <button
            type="button"
            onClick={loadOverview}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-white transition hover:bg-white/15"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={handleEmergencyStop}
              disabled={actionBusy === 'emergency'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-red-700 disabled:opacity-50"
            >
              <AlertOctagon className="h-3.5 w-3.5" />
              Emergency Stop
            </button>
          )}
        </div>
      </div>

      {/* Group / Channel / Admin User Broadcast Switcher */}
      <div
        className={`grid gap-2 rounded-xl border border-white/10 bg-[#09090c] p-1.5 ${
          isAdmin ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-1 sm:grid-cols-2'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            setTargetType('group');
            setSelectedIds([]);
          }}
          className={`flex items-center justify-center gap-2 rounded-lg py-2.5 text-xs font-bold transition-colors ${
            targetType === 'group'
              ? 'bg-red-600 text-white shadow-sm'
              : 'text-neutral-300 hover:bg-white/5 hover:text-white'
          }`}
        >
          <Users className="h-4 w-4" />
          Group Broadcast ({overview?.groups.length ?? 0} verified)
        </button>
        <button
          type="button"
          onClick={() => {
            setTargetType('channel');
            setSelectedIds([]);
          }}
          className={`flex items-center justify-center gap-2 rounded-lg py-2.5 text-xs font-bold transition-colors ${
            targetType === 'channel'
              ? 'bg-red-600 text-white shadow-sm'
              : 'text-neutral-300 hover:bg-white/5 hover:text-white'
          }`}
        >
          <Radio className="h-4 w-4" />
          Channel Broadcast ({overview?.channels.length ?? 0} verified)
        </button>
        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              setTargetType('user');
              setSelectedIds([]);
              setSelectionMode('all');
            }}
            className={`flex items-center justify-center gap-2 rounded-lg py-2.5 text-xs font-bold transition-colors ${
              targetType === 'user'
                ? 'bg-red-600 text-white shadow-sm'
                : 'text-neutral-300 hover:bg-white/5 hover:text-white'
            }`}
          >
            <UserCheck className="h-4 w-4" />
            User Broadcast ({overview?.usersCount ?? 0} active)
          </button>
        )}
      </div>

      {/* Delivery KPIs */}
      {overview && currentStats && (
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-white/10 bg-[#09090c] p-4 text-white">
            <p className="text-[11px] font-semibold text-neutral-400">
              {targetType === 'group'
                ? 'Group Jobs'
                : targetType === 'channel'
                  ? 'Channel Jobs'
                  : 'User Jobs'}
            </p>
            <p className="mt-1 font-display text-2xl font-bold text-white tabular-nums">
              {currentStats.totalJobs}
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#09090c] p-4 text-white">
            <p className="text-[11px] font-semibold text-neutral-400">Delivered</p>
            <p className="mt-1 font-display text-2xl font-bold text-emerald-400 tabular-nums">
              {currentStats.sentDeliveries}
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#09090c] p-4 text-white">
            <p className="text-[11px] font-semibold text-neutral-400">Failed Deliveries</p>
            <p className="mt-1 font-display text-2xl font-bold text-red-500 tabular-nums">
              {currentStats.failedDeliveries}
            </p>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#09090c] p-4 text-white">
            <p className="text-[11px] font-semibold text-neutral-400">Dry-Run Validated</p>
            <p className="mt-1 font-display text-2xl font-bold text-white tabular-nums">
              {currentStats.dryRunValidated}
            </p>
          </div>
        </section>
      )}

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

      {/* Composer + Live Preview */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <form
          onSubmit={handleCreateJob}
          className="space-y-4 rounded-2xl border border-white/10 bg-[#09090c] p-5 text-white lg:col-span-2"
        >
          <h2 className="font-display text-base font-bold text-white">
            {targetType === 'group'
              ? 'Compose Group Broadcast'
              : targetType === 'channel'
                ? 'Compose Channel Broadcast'
                : 'Compose User Broadcast (Bot DM)'}
          </h2>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-300">
                Campaign Title
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Weekly Announcement"
                className="w-full rounded-lg border border-white/15 bg-[#111116] px-3 py-2 text-xs text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-300">
                Message Type
              </label>
              <select
                value={messageType}
                onChange={(e) => {
                  setMessageType(e.target.value as 'text' | 'photo' | 'video' | 'document');
                  setMediaSource(null);
                  setMediaRef('');
                  setMediaFilename(null);
                }}
                className="w-full rounded-lg border border-white/15 bg-[#111116] px-3 py-2 text-xs font-medium text-white focus:border-red-500 focus:outline-none"
              >
                <option value="text">Text Message</option>
                <option value="photo">Photo + Caption</option>
                <option value="video">Video + Caption</option>
                <option value="document">Document + Caption</option>
              </select>
            </div>
          </div>

          {/* Destination Selection */}
          <div className="space-y-2.5 rounded-xl border border-white/10 bg-[#111116] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-white">
                {targetType === 'user'
                  ? `Active Bot Users (${overview?.usersCount ?? 0} reachable via DM)`
                  : `Target ${targetType === 'group' ? 'Groups' : 'Channels'} (${activeDestinations.length} available)`}
              </span>
              {targetType !== 'user' && (
                <div className="flex gap-3 text-xs text-neutral-300">
                  <label className="flex items-center gap-1.5 font-medium">
                    <input
                      type="radio"
                      checked={selectionMode === 'all'}
                      onChange={() => setSelectionMode('all')}
                      className="accent-red-600"
                    />
                    All Verified
                  </label>
                  <label className="flex items-center gap-1.5 font-medium">
                    <input
                      type="radio"
                      checked={selectionMode === 'selected'}
                      onChange={() => setSelectionMode('selected')}
                      className="accent-red-600"
                    />
                    Selected Only
                  </label>
                </div>
              )}
            </div>

            {targetType === 'user' ? (
              <p className="text-xs text-neutral-400">
                Sends directly to non-blocked Telegram users who have started the bot with{' '}
                <code className="font-mono text-red-400">/start</code>. Blocked users are automatically marked and skipped.
              </p>
            ) : activeDestinations.length === 0 ? (
              <p className="text-xs text-red-400">
                No verified {targetType === 'group' ? 'groups' : 'channels'} connected to your account yet. Click Add{' '}
                {targetType === 'group' ? 'Group' : 'Channel'} above first.
              </p>
            ) : (
              selectionMode === 'selected' && (
                <div className="grid max-h-40 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                  {activeDestinations.map((d) => {
                    const checked = selectedIds.includes(d.id);
                    return (
                      <label
                        key={d.id}
                        className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                          checked
                            ? 'border-red-500/60 bg-red-600/15 text-white'
                            : 'border-white/10 bg-[#09090c] text-neutral-300'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedIds((prev) =>
                              checked ? prev.filter((id) => id !== d.id) : [...prev, d.id]
                            )
                          }
                          className="accent-red-600"
                        />
                        <span className="truncate font-medium">{d.title}</span>
                      </label>
                    );
                  })}
                </div>
              )
            )}
          </div>

          {/* Media Upload / File ID */}
          {messageType !== 'text' && (
            <div className="space-y-3 rounded-xl border border-white/10 bg-[#111116] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-white uppercase">
                  Attach {messageType}
                </span>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-red-500/45 bg-red-600/15 px-3 py-1.5 text-xs font-semibold text-red-200 hover:bg-red-600/30">
                  <Upload className="h-3.5 w-3.5" />
                  {uploading ? 'Uploading…' : 'Upload File'}
                  <input
                    type="file"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleFileUpload(f);
                    }}
                  />
                </label>
              </div>
              <input
                type="text"
                value={mediaRef}
                onChange={(e) => {
                  setMediaRef(e.target.value);
                  if (!mediaSource) setMediaSource('file_id');
                }}
                placeholder="Or paste a Telegram file_id or HTTPS media URL"
                className="w-full rounded-lg border border-white/15 bg-[#09090c] px-3 py-2 font-mono text-xs text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
              />
              {mediaFilename && (
                <p className="text-[11px] font-semibold text-emerald-400">
                  Uploaded: {mediaFilename}
                </p>
              )}
            </div>
          )}

          {/* Message Body */}
          <div>
            <label className="mb-1 block text-xs font-semibold text-neutral-300">
              {messageType === 'text' ? 'Message Text' : 'Media Caption'}
            </label>
            <textarea
              rows={5}
              required={messageType === 'text'}
              value={textContent}
              onChange={(e) => setTextContent(e.target.value)}
              placeholder="Write your announcement clearly…"
              className="w-full rounded-lg border border-white/15 bg-[#111116] p-3 text-xs leading-relaxed text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
            />
          </div>

          {/* Inline URL Buttons */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-neutral-300">Inline URL Buttons</span>
              <button
                type="button"
                onClick={() => setButtons((prev) => [...prev, { text: '', url: 'https://' }])}
                className="inline-flex items-center gap-1 text-xs font-semibold text-red-400 hover:text-red-300"
              >
                <Plus className="h-3.5 w-3.5" /> Add Button
              </button>
            </div>
            {buttons.map((btn, i) => (
              <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                <input
                  type="text"
                  placeholder="Button Label"
                  value={btn.text}
                  onChange={(e) =>
                    setButtons((prev) =>
                      prev.map((item, idx) => (idx === i ? { ...item, text: e.target.value } : item))
                    )
                  }
                  className="rounded-lg border border-white/15 bg-[#111116] px-3 py-1.5 text-xs text-white sm:col-span-2"
                />
                <input
                  type="url"
                  placeholder="https://example.com"
                  value={btn.url}
                  onChange={(e) =>
                    setButtons((prev) =>
                      prev.map((item, idx) => (idx === i ? { ...item, url: e.target.value } : item))
                    )
                  }
                  className="rounded-lg border border-white/15 bg-[#111116] px-3 py-1.5 font-mono text-xs text-white sm:col-span-2"
                />
                <button
                  type="button"
                  onClick={() => setButtons((prev) => prev.filter((_, idx) => idx !== i))}
                  className="inline-flex items-center justify-center rounded-lg border border-white/15 bg-white/5 text-neutral-400 hover:border-red-500/50 hover:text-red-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          {/* Delivery Options */}
          <div className="grid grid-cols-1 gap-3 border-t border-white/10 pt-3 sm:grid-cols-3">
            <label className="flex items-center gap-2 text-xs font-medium text-neutral-300">
              <input
                type="checkbox"
                checked={dryRun}
                onChange={(e) => setDryRun(e.target.checked)}
                className="h-4 w-4 accent-red-600"
              />
              Dry Run (Validate first)
            </label>
            {targetType !== 'user' ? (
              <label className="flex items-center gap-2 text-xs font-medium text-neutral-300">
                <input
                  type="checkbox"
                  checked={pinMessage}
                  onChange={(e) => setPinMessage(e.target.checked)}
                  className="h-4 w-4 accent-red-600"
                />
                Pin where permitted
              </label>
            ) : (
              <div className="text-[11px] text-neutral-500">Pinning disabled for DMs</div>
            )}
            <div>
              <input
                type="datetime-local"
                value={scheduledFor}
                onChange={(e) => setScheduledFor(e.target.value)}
                aria-label="Schedule broadcast time"
                className="w-full rounded-lg border border-white/15 bg-[#111116] px-2.5 py-1.5 text-xs text-white"
              />
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={creating || eligibleTargetCount === 0}
              className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-red-700 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {creating
                ? 'Starting…'
                : dryRun
                  ? 'Run Dry-Run Now'
                  : scheduledFor
                    ? 'Schedule Broadcast'
                    : 'Send Broadcast Now'}
            </button>
          </div>
        </form>

        {/* Live Message Preview */}
        <div className="rounded-2xl border border-white/10 bg-[#09090c] p-5 text-white">
          <div className="mb-3 flex items-center gap-2">
            <Eye className="h-4 w-4 text-red-500" />
            <h2 className="font-display text-base font-bold text-white">Telegram Preview</h2>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#111116] p-4">
            <p className="font-mono text-[11px] font-bold text-red-400 uppercase">
              {targetType === 'group'
                ? 'Group Message'
                : targetType === 'channel'
                  ? 'Channel Post'
                  : 'Direct User Message'}{' '}
              · {messageType}
              {dryRun ? ' · DRY RUN' : ' · LIVE'}
            </p>
            {messageType !== 'text' && (
              <div className="mt-2 rounded-lg border border-dashed border-white/20 bg-[#09090c] px-3 py-4 text-center font-mono text-[11px] text-neutral-400">
                [{messageType.toUpperCase()}: {mediaFilename || mediaRef || 'No media attached'}]
              </div>
            )}
            <p className="mt-2.5 whitespace-pre-wrap text-xs leading-relaxed text-neutral-100">
              {textContent || 'Your broadcast message preview appears here…'}
            </p>
            {buttons.filter((b) => b.text.trim()).length > 0 && (
              <div className="mt-3 space-y-1.5">
                {buttons
                  .filter((b) => b.text.trim())
                  .map((b, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-red-500/45 bg-red-600/15 py-1.5 text-center text-xs font-semibold text-red-200"
                    >
                      {b.text} ↗
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Job History + Selected Job Controls & Failed Retry */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-white/10 bg-[#09090c] p-5 text-white">
          <h2 className="mb-3 font-display text-base font-bold text-white">
            {targetType === 'group'
              ? 'Group Broadcast History'
              : targetType === 'channel'
                ? 'Channel Broadcast History'
                : 'User Broadcast History'}
          </h2>
          {filteredJobs.length === 0 ? (
            <p className="text-xs text-neutral-400">No {targetType} broadcast jobs yet.</p>
          ) : (
            <div className="divide-y divide-white/10">
              {filteredJobs.map((job) => (
                <button
                  key={job.id}
                  type="button"
                  onClick={() => setSelectedJobId(job.id)}
                  className={`flex w-full items-center justify-between gap-3 py-3 text-left transition ${
                    selectedJobId === job.id
                      ? 'rounded-lg bg-red-600/15 px-2.5'
                      : 'hover:bg-white/[0.03] px-1'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-white">
                      #{job.id} · {job.title}
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] text-neutral-400 tabular-nums">
                      {job.sentCount}/{job.totalRecipients} sent · {job.failedCount} failed
                      {job.dryRun ? ' · DRY-RUN' : ''}
                    </p>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] font-bold text-red-400 uppercase">
                    {job.status}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Selected Job Inspector */}
        <div className="rounded-2xl border border-white/10 bg-[#09090c] p-5 text-white">
          <h2 className="mb-3 font-display text-base font-bold text-white">
            Delivery Inspector &amp; Controls
          </h2>

          {!jobDetail ? (
            <p className="text-xs text-neutral-400">
              Select a broadcast job from the history list to confirm delivery, pause/resume/stop, retry failed deliveries, or export CSV.
            </p>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-white/10 bg-[#111116] p-3.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-white">
                    Job #{jobDetail.job.id} · {jobDetail.job.title}
                  </span>
                  <span className="font-mono font-bold text-red-400 uppercase">
                    {jobDetail.job.status}
                  </span>
                </div>
                <p className="mt-1 text-neutral-300 tabular-nums">
                  {jobDetail.job.sentCount} sent · {jobDetail.job.failedCount} failed ·{' '}
                  {jobDetail.job.totalRecipients} total
                </p>
                {jobDetail.job.lastError && (
                  <p className="mt-1 font-mono text-[11px] text-red-400">
                    {jobDetail.job.lastError}
                  </p>
                )}
              </div>

              {/* Action Controls */}
              <div className="flex flex-wrap gap-2">
                {jobDetail.job.status === 'awaiting_confirmation' && (
                  <>
                    <button
                      type="button"
                      disabled={Boolean(actionBusy)}
                      onClick={() => runJobAction(jobDetail.job.id, 'confirm', { dryRun: false })}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" /> Confirm Live Send
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(actionBusy)}
                      onClick={() => runJobAction(jobDetail.job.id, 'confirm', { dryRun: true })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/15 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" /> Run Dry-Run
                    </button>
                  </>
                )}

                {jobDetail.job.status === 'running' && (
                  <button
                    type="button"
                    onClick={() => runJobAction(jobDetail.job.id, 'pause')}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/15"
                  >
                    <Pause className="h-3.5 w-3.5" /> Pause
                  </button>
                )}

                {jobDetail.job.status === 'paused' && (
                  <button
                    type="button"
                    onClick={() => runJobAction(jobDetail.job.id, 'resume')}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                  >
                    <Play className="h-3.5 w-3.5" /> Resume
                  </button>
                )}

                {['running', 'paused', 'scheduled', 'awaiting_confirmation', 'draft'].includes(
                  jobDetail.job.status
                ) && (
                  <button
                    type="button"
                    disabled={Boolean(actionBusy)}
                    onClick={() => runJobAction(jobDetail.job.id, 'cancel')}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-500/45 bg-red-600/20 px-3 py-1.5 text-xs font-semibold text-red-200 hover:bg-red-600/35 disabled:opacity-50"
                  >
                    <XCircle className="h-3.5 w-3.5" /> Cancel Broadcast
                  </button>
                )}

                {jobDetail.job.failedCount > 0 &&
                  ['completed', 'stopped', 'failed'].includes(jobDetail.job.status) && (
                    <button
                      type="button"
                      disabled={Boolean(actionBusy)}
                      onClick={() => runJobAction(jobDetail.job.id, 'retry')}
                      className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Retry Failed ({jobDetail.job.failedCount})
                    </button>
                  )}

                {jobDetail.job.sentCount > 0 &&
                  !jobDetail.job.dryRun &&
                  jobDetail.job.targetType !== 'user' && (
                    <button
                      type="button"
                      onClick={() => runJobAction(jobDetail.job.id, 'pin')}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/15"
                    >
                      <Pin className="h-3.5 w-3.5" /> Pin Sent
                    </button>
                  )}

                <button
                  type="button"
                  onClick={() => handleExportJobCsv(jobDetail.job.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/15"
                >
                  <Download className="h-3.5 w-3.5" /> Export CSV
                </button>
              </div>

              {/* Recipient Breakdown */}
              <div className="max-h-60 divide-y divide-white/10 overflow-y-auto rounded-xl border border-white/10 bg-[#111116]">
                {jobDetail.recipients.map((r) => (
                  <div
                    key={r.id}
                    className="flex items-start justify-between gap-2 px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-white">{r.destinationTitle}</p>
                      <p className="font-mono text-[10px] text-neutral-400">{r.telegramChatId}</p>
                      {r.errorMessage && (
                        <p className="mt-0.5 text-[11px] text-red-400">{r.errorMessage}</p>
                      )}
                    </div>
                    <span
                      className={`shrink-0 font-mono text-[10px] font-bold uppercase ${
                        r.status === 'sent' || r.status === 'dry_run_ok'
                          ? 'text-emerald-400'
                          : r.status === 'failed'
                            ? 'text-red-400'
                            : 'text-neutral-400'
                      }`}
                    >
                      {r.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
