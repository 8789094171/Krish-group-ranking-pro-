import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertOctagon,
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
  Square,
  Trash2,
  Upload,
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
  const [targetType, setTargetType] = useState<'group' | 'channel'>('group');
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

      const payload: Record<string, unknown> = {
        title: title.trim() || `${targetType === 'group' ? 'Group' : 'Channel'} Broadcast`,
        targetType,
        selectionMode,
        destinationIds: selectionMode === 'selected' ? selectedIds : undefined,
        messageType,
        textContent: textContent.trim(),
        mediaSource: messageType === 'text' ? null : mediaSource || (mediaRef ? 'file_id' : null),
        mediaRef: messageType === 'text' ? null : mediaRef.trim() || null,
        mediaFilename,
        mediaMimeType,
        inlineButtons: validButtons.length > 0 ? validButtons : undefined,
        pinMessage,
        dryRun,
        scheduledFor: scheduledFor ? new Date(scheduledFor).toISOString() : null,
      };

      const res = await apiRequest<{ job: BroadcastJobRecord }>('/api/broadcast/jobs', {
        method: 'POST',
        token,
        body: payload,
      });

      setSelectedJobId(res.job.id);
      setNotice(`Draft broadcast #${res.job.id} prepared. Review preview and confirm to send.`);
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
        <div className="mx-auto max-w-lg rounded-2xl border border-neutral-200 bg-white p-8 text-center">
          <Megaphone className="mx-auto h-10 w-10 text-red-600" />
          <h1 className="mt-3 font-display text-lg font-bold text-neutral-900">
            Authorized Telegram Broadcast Center
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-neutral-600">
            Sign in to broadcast text, media, and inline buttons strictly to your own connected Telegram groups and channels with live dry-run, scheduling, delivery reports, and retry support.
          </p>
          <button
            type="button"
            onClick={onNavigateAuth}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-red-700"
          >
            <LogIn className="h-3.5 w-3.5" />
            Sign In to Open Broadcast Center
          </button>
        </div>
      </div>
    );
  }

  const activeDestinations =
    targetType === 'group' ? overview?.groups || [] : overview?.channels || [];
  const filteredJobs = (overview?.jobs || []).filter((j) => j.targetType === targetType);
  const isAdmin = profile?.role === 'admin';

  return (
    <div className="space-y-6">
      <IntegrationBanner integration={integration} maintenanceMode={maintenanceMode} />

      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold tracking-wider text-red-600 uppercase">
            {isAdmin ? 'Platform Admin Broadcast Engine' : 'Authorized Owner Broadcast Center'}
          </p>
          <h1 className="font-display text-2xl font-bold text-neutral-900">
            Real Telegram Broadcast Center
          </h1>
          <p className="text-xs text-neutral-500">
            {isAdmin
              ? 'Full access to all verified groups and channels.'
              : `Scoped strictly to your connected groups & channels · Daily quota: ${overview?.usedToday ?? 0}/${overview?.permissions?.dailyBroadcastLimit ?? 10}.`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenConnect(targetType)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
          >
            <Plus className="h-3.5 w-3.5" />
            Add {targetType === 'group' ? 'Group' : 'Channel'}
          </button>
          <button
            type="button"
            onClick={loadOverview}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={handleEmergencyStop}
              disabled={actionBusy === 'emergency'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-2 text-xs font-semibold text-white hover:bg-red-700"
            >
              <AlertOctagon className="h-3.5 w-3.5" />
              Emergency Stop
            </button>
          )}
        </div>
      </div>

      {/* Separate Group Broadcast vs Channel Broadcast Switcher */}
      <div className="grid grid-cols-2 gap-3 rounded-xl border border-neutral-200 bg-white p-1.5">
        <button
          type="button"
          onClick={() => {
            setTargetType('group');
            setSelectedIds([]);
          }}
          className={`flex items-center justify-center gap-2 rounded-lg py-2.5 text-xs font-bold transition-colors ${
            targetType === 'group'
              ? 'bg-red-600 text-white shadow-xs'
              : 'text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900'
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
              ? 'bg-red-600 text-white shadow-xs'
              : 'text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900'
          }`}
        >
          <Radio className="h-4 w-4" />
          Channel Broadcast ({overview?.channels.length ?? 0} verified)
        </button>
      </div>

      {/* Delivery KPIs */}
      {overview && (
        <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-xl border border-neutral-200 bg-white p-4">
            <p className="text-[11px] font-semibold text-neutral-500">
              {targetType === 'group' ? 'Group Jobs' : 'Channel Jobs'}
            </p>
            <p className="mt-1 font-display text-2xl font-bold text-neutral-900 tabular-nums">
              {targetType === 'group'
                ? overview.stats.groups.totalJobs
                : overview.stats.channels.totalJobs}
            </p>
          </div>
          <div className="rounded-xl border border-neutral-200 bg-white p-4">
            <p className="text-[11px] font-semibold text-neutral-500">Delivered</p>
            <p className="mt-1 font-display text-2xl font-bold text-emerald-700 tabular-nums">
              {targetType === 'group'
                ? overview.stats.groups.sentDeliveries
                : overview.stats.channels.sentDeliveries}
            </p>
          </div>
          <div className="rounded-xl border border-neutral-200 bg-white p-4">
            <p className="text-[11px] font-semibold text-neutral-500">Failed Deliveries</p>
            <p className="mt-1 font-display text-2xl font-bold text-red-600 tabular-nums">
              {targetType === 'group'
                ? overview.stats.groups.failedDeliveries
                : overview.stats.channels.failedDeliveries}
            </p>
          </div>
          <div className="rounded-xl border border-neutral-200 bg-white p-4">
            <p className="text-[11px] font-semibold text-neutral-500">Dry-Run Validated</p>
            <p className="mt-1 font-display text-2xl font-bold text-neutral-900 tabular-nums">
              {targetType === 'group'
                ? overview.stats.groups.dryRunValidated
                : overview.stats.channels.dryRunValidated}
            </p>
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

      {/* Composer + Live Preview */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <form
          onSubmit={handleCreateJob}
          className="space-y-4 rounded-xl border border-neutral-200 bg-white p-6 lg:col-span-2"
        >
          <h2 className="font-display text-base font-bold text-neutral-900">
            {targetType === 'group' ? 'Compose Group Broadcast' : 'Compose Channel Broadcast'}
          </h2>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-700">Campaign Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Weekly Announcement"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs focus:border-red-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-700">Message Type</label>
              <select
                value={messageType}
                onChange={(e) => {
                  setMessageType(e.target.value as 'text' | 'photo' | 'video' | 'document');
                  setMediaSource(null);
                  setMediaRef('');
                  setMediaFilename(null);
                }}
                className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium"
              >
                <option value="text">Text Message</option>
                <option value="photo">Photo + Caption</option>
                <option value="video">Video + Caption</option>
                <option value="document">Document + Caption</option>
              </select>
            </div>
          </div>

          {/* Destination Selection */}
          <div className="rounded-lg border border-neutral-200 p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-neutral-800">
                Target {targetType === 'group' ? 'Groups' : 'Channels'} ({activeDestinations.length} available)
              </span>
              <div className="flex gap-2 text-xs">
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
            </div>

            {activeDestinations.length === 0 ? (
              <p className="text-xs text-red-700">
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
                          checked ? 'border-red-400 bg-red-50/60' : 'border-neutral-200'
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
                        <span className="truncate font-medium text-neutral-800">{d.title}</span>
                      </label>
                    );
                  })}
                </div>
              )
            )}
          </div>

          {/* Media Upload / File ID */}
          {messageType !== 'text' && (
            <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-neutral-800 uppercase">
                  Attach {messageType}
                </span>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50">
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
                className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-xs focus:border-red-600 focus:outline-none"
              />
              {mediaFilename && (
                <p className="text-[11px] font-semibold text-emerald-700">
                  Uploaded: {mediaFilename}
                </p>
              )}
            </div>
          )}

          {/* Message Body */}
          <div>
            <label className="mb-1 block text-xs font-semibold text-neutral-700">
              {messageType === 'text' ? 'Message Text' : 'Media Caption'}
            </label>
            <textarea
              rows={5}
              required={messageType === 'text'}
              value={textContent}
              onChange={(e) => setTextContent(e.target.value)}
              placeholder="Write your announcement clearly…"
              className="w-full rounded-lg border border-neutral-300 p-3 text-xs leading-relaxed focus:border-red-600 focus:outline-none"
            />
          </div>

          {/* Inline URL Buttons */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-neutral-700">Inline URL Buttons</span>
              <button
                type="button"
                onClick={() => setButtons((prev) => [...prev, { text: '', url: 'https://' }])}
                className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 hover:underline"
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
                  className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs sm:col-span-2"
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
                  className="rounded-lg border border-neutral-300 px-3 py-1.5 font-mono text-xs sm:col-span-2"
                />
                <button
                  type="button"
                  onClick={() => setButtons((prev) => prev.filter((_, idx) => idx !== i))}
                  className="inline-flex items-center justify-center rounded-lg border border-neutral-200 text-neutral-500 hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          {/* Delivery Options */}
          <div className="grid grid-cols-1 gap-3 border-t border-neutral-100 pt-3 sm:grid-cols-3">
            <label className="flex items-center gap-2 text-xs font-medium text-neutral-700">
              <input
                type="checkbox"
                checked={dryRun}
                onChange={(e) => setDryRun(e.target.checked)}
                className="h-4 w-4 accent-red-600"
              />
              Dry Run (Validate permissions only)
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-neutral-700">
              <input
                type="checkbox"
                checked={pinMessage}
                onChange={(e) => setPinMessage(e.target.checked)}
                className="h-4 w-4 accent-red-600"
              />
              Pin where permitted
            </label>
            <div>
              <input
                type="datetime-local"
                value={scheduledFor}
                onChange={(e) => setScheduledFor(e.target.value)}
                aria-label="Schedule broadcast time"
                className="w-full rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs"
              />
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={creating || activeDestinations.length === 0}
              className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {creating ? 'Preparing…' : 'Create & Preview Broadcast'}
            </button>
          </div>
        </form>

        {/* Live Message Preview */}
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <div className="mb-3 flex items-center gap-2">
            <Eye className="h-4 w-4 text-red-600" />
            <h2 className="font-display text-base font-bold text-neutral-900">Telegram Preview</h2>
          </div>

          <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-4">
            <p className="text-[11px] font-bold text-red-600 uppercase">
              {targetType === 'group' ? 'Group Message' : 'Channel Post'} · {messageType}
              {dryRun ? ' · DRY RUN' : ' · LIVE'}
            </p>
            {messageType !== 'text' && (
              <div className="mt-2 rounded-lg border border-dashed border-neutral-300 bg-white px-3 py-4 text-center font-mono text-[11px] text-neutral-500">
                [{messageType.toUpperCase()}: {mediaFilename || mediaRef || 'No media attached'}]
              </div>
            )}
            <p className="mt-2.5 whitespace-pre-wrap text-xs leading-relaxed text-neutral-900">
              {textContent || 'Your broadcast message preview appears here…'}
            </p>
            {buttons.filter((b) => b.text.trim()).length > 0 && (
              <div className="mt-3 space-y-1.5">
                {buttons
                  .filter((b) => b.text.trim())
                  .map((b, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-red-200 bg-white py-1.5 text-center text-xs font-semibold text-red-700"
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
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <h2 className="mb-3 font-display text-base font-bold text-neutral-900">
            {targetType === 'group' ? 'Group Broadcast History' : 'Channel Broadcast History'}
          </h2>
          {filteredJobs.length === 0 ? (
            <p className="text-xs text-neutral-500">No {targetType} broadcast jobs yet.</p>
          ) : (
            <div className="divide-y divide-neutral-100">
              {filteredJobs.map((job) => (
                <button
                  key={job.id}
                  type="button"
                  onClick={() => setSelectedJobId(job.id)}
                  className={`flex w-full items-center justify-between gap-3 py-3 text-left ${
                    selectedJobId === job.id ? 'bg-red-50/60 px-2 rounded-lg' : 'hover:bg-neutral-50'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-neutral-900">
                      #{job.id} · {job.title}
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] text-neutral-500 tabular-nums">
                      {job.sentCount}/{job.totalRecipients} sent · {job.failedCount} failed
                      {job.dryRun ? ' · DRY-RUN' : ''}
                    </p>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] font-bold text-red-700 uppercase">
                    {job.status}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Selected Job Inspector */}
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <h2 className="mb-3 font-display text-base font-bold text-neutral-900">
            Delivery Inspector & Controls
          </h2>

          {!jobDetail ? (
            <p className="text-xs text-neutral-500">
              Select a broadcast job from the history list to confirm delivery, pause/resume/stop, retry failed deliveries, or export CSV.
            </p>
          ) : (
            <div className="space-y-4">
              <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-neutral-900">
                    Job #{jobDetail.job.id} · {jobDetail.job.title}
                  </span>
                  <span className="font-mono font-bold text-red-600 uppercase">
                    {jobDetail.job.status}
                  </span>
                </div>
                <p className="mt-1 text-neutral-600 tabular-nums">
                  {jobDetail.job.sentCount} sent · {jobDetail.job.failedCount} failed ·{' '}
                  {jobDetail.job.totalRecipients} total
                </p>
              </div>

              {/* Action Controls */}
              <div className="flex flex-wrap gap-2">
                {jobDetail.job.status === 'awaiting_confirmation' && (
                  <>
                    <button
                      type="button"
                      disabled={Boolean(actionBusy)}
                      onClick={() => runJobAction(jobDetail.job.id, 'confirm', { dryRun: false })}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                    >
                      <Send className="h-3.5 w-3.5" /> Confirm Live Send
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(actionBusy)}
                      onClick={() => runJobAction(jobDetail.job.id, 'confirm', { dryRun: true })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> Run Dry-Run
                    </button>
                  </>
                )}

                {jobDetail.job.status === 'running' && (
                  <button
                    type="button"
                    onClick={() => runJobAction(jobDetail.job.id, 'pause')}
                    className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800"
                  >
                    <Pause className="h-3.5 w-3.5" /> Pause
                  </button>
                )}

                {jobDetail.job.status === 'paused' && (
                  <button
                    type="button"
                    onClick={() => runJobAction(jobDetail.job.id, 'resume')}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    <Play className="h-3.5 w-3.5" /> Resume
                  </button>
                )}

                {['running', 'paused'].includes(jobDetail.job.status) && (
                  <button
                    type="button"
                    onClick={() => runJobAction(jobDetail.job.id, 'stop')}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700"
                  >
                    <Square className="h-3.5 w-3.5" /> Stop
                  </button>
                )}

                {['awaiting_confirmation', 'scheduled'].includes(jobDetail.job.status) && (
                  <button
                    type="button"
                    onClick={() => runJobAction(jobDetail.job.id, 'cancel')}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700"
                  >
                    <XCircle className="h-3.5 w-3.5" /> Cancel
                  </button>
                )}

                {jobDetail.job.failedCount > 0 &&
                  ['completed', 'stopped', 'failed'].includes(jobDetail.job.status) && (
                    <button
                      type="button"
                      disabled={Boolean(actionBusy)}
                      onClick={() => runJobAction(jobDetail.job.id, 'retry')}
                      className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Retry Failed ({jobDetail.job.failedCount})
                    </button>
                  )}

                {jobDetail.job.sentCount > 0 && !jobDetail.job.dryRun && (
                  <button
                    type="button"
                    onClick={() => runJobAction(jobDetail.job.id, 'pin')}
                    className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800"
                  >
                    <Pin className="h-3.5 w-3.5" /> Pin Sent
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handleExportJobCsv(jobDetail.job.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800"
                >
                  <Download className="h-3.5 w-3.5" /> Export CSV
                </button>
              </div>

              {/* Recipient Breakdown */}
              <div className="max-h-60 overflow-y-auto divide-y divide-neutral-100 rounded-lg border border-neutral-200">
                {jobDetail.recipients.map((r) => (
                  <div key={r.id} className="flex items-start justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-neutral-900">{r.destinationTitle}</p>
                      <p className="font-mono text-[10px] text-neutral-500">{r.telegramChatId}</p>
                      {r.errorMessage && (
                        <p className="mt-0.5 text-[11px] text-red-600">{r.errorMessage}</p>
                      )}
                    </div>
                    <span
                      className={`shrink-0 font-mono text-[10px] font-bold uppercase ${
                        r.status === 'sent' || r.status === 'dry_run_ok'
                          ? 'text-emerald-700'
                          : r.status === 'failed'
                          ? 'text-red-600'
                          : 'text-neutral-500'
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
