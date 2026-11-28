import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowUp,
  Bug,
  CheckCircle2,
  GitBranch,
  Lightbulb,
  Megaphone,
  Plus,
  RefreshCw,
  Rocket,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type {
  FeatureRequestRecord,
  UpdatesOverviewResponse,
} from '../types/api';

interface UpdatesPageProps {
  onNavigateAuth: () => void;
}

const STATUS_OPTIONS = [
  'all',
  'submitted',
  'under_review',
  'planned',
  'in_development',
  'testing',
  'released',
  'rejected',
] as const;

const STATUS_COLORS: Record<string, string> = {
  submitted: 'text-neutral-700 bg-neutral-100 border-neutral-200',
  under_review: 'text-amber-800 bg-amber-50 border-amber-200',
  planned: 'text-blue-800 bg-blue-50 border-blue-200',
  in_development: 'text-red-700 bg-red-50 border-red-200',
  testing: 'text-purple-800 bg-purple-50 border-purple-200',
  released: 'text-emerald-800 bg-emerald-50 border-emerald-200',
  rejected: 'text-neutral-500 bg-neutral-100 border-neutral-200',
};

export const UpdatesPage: React.FC<UpdatesPageProps> = ({ onNavigateAuth }) => {
  const { user, profile, getIdToken } = useAuth();
  const isAdmin = profile?.role === 'admin';

  const [data, setData] = useState<UpdatesOverviewResponse | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // New Feature / Bug Request Form
  const [reqType, setReqType] = useState<'feature' | 'bug' | 'improvement'>('feature');
  const [reqTitle, setReqTitle] = useState('');
  const [reqDesc, setReqDesc] = useState('');
  const [reqPriority, setReqPriority] = useState<'low' | 'normal' | 'high'>('normal');

  // Admin Release Publisher Form
  const [showPublishForm, setShowPublishForm] = useState(false);
  const [relVersion, setRelVersion] = useState('');
  const [relTitle, setRelTitle] = useState('');
  const [relSummary, setRelSummary] = useState('');
  const [relType, setRelType] = useState<'major' | 'minor' | 'patch' | 'maintenance'>('minor');
  const [relItemsText, setRelItemsText] = useState('');
  const [relMaintenance, setRelMaintenance] = useState(false);
  const [relNotifyUsers, setRelNotifyUsers] = useState(true);

  const loadUpdates = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = user ? await getIdToken() : null;
      const qs = new URLSearchParams();
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (typeFilter !== 'all') qs.set('type', typeFilter);
      const url = qs.toString() ? `/api/updates?${qs.toString()}` : '/api/updates';
      const res = await apiRequest<UpdatesOverviewResponse>(url, { token });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load platform updates.');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken, statusFilter, typeFilter]);

  useEffect(() => {
    loadUpdates();
  }, [loadUpdates]);

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onNavigateAuth();
      return;
    }
    setBusy('submit-req');
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/updates/requests', {
        method: 'POST',
        token,
        body: {
          requestType: reqType,
          title: reqTitle.trim(),
          description: reqDesc.trim(),
          priority: reqPriority,
        },
      });
      setReqTitle('');
      setReqDesc('');
      setNotice('Your request has been saved to PostgreSQL and is now open for voting.');
      await loadUpdates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit request.');
    } finally {
      setBusy(null);
    }
  };

  const handleVote = async (requestId: number) => {
    if (!user) {
      onNavigateAuth();
      return;
    }
    setBusy(`vote:${requestId}`);
    setError(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/updates/requests/${requestId}/vote`, {
        method: 'POST',
        token,
      });
      await loadUpdates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record upvote.');
    } finally {
      setBusy(null);
    }
  };

  const handleAdminStatusChange = async (
    requestId: number,
    nextStatus: FeatureRequestRecord['status']
  ) => {
    setBusy(`status:${requestId}`);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/admin/requests/${requestId}`, {
        method: 'PATCH',
        token,
        body: { status: nextStatus },
      });
      setNotice(`Request #${requestId} updated to ${nextStatus.replace('_', ' ')}.`);
      await loadUpdates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update request status.');
    } finally {
      setBusy(null);
    }
  };

  const handlePublishRelease = async (e: React.FormEvent) => {
    e.preventDefault();
    const changelogItems = relItemsText
      .split('\n')
      .map((l) => l.replace(/^[-•*]\s*/, '').trim())
      .filter(Boolean);
    if (changelogItems.length === 0) {
      setError('Add at least one changelog line (one item per line).');
      return;
    }
    setBusy('publish-release');
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/admin/releases', {
        method: 'POST',
        token,
        body: {
          version: relVersion.trim(),
          title: relTitle.trim(),
          summary: relSummary.trim(),
          releaseType: relType,
          changelogItems,
          isPublished: true,
          isMaintenanceNotice: relMaintenance,
          notifyUsers: relNotifyUsers,
        },
      });
      setRelVersion('');
      setRelTitle('');
      setRelSummary('');
      setRelItemsText('');
      setShowPublishForm(false);
      setNotice('New platform release published and synced to Telegram /updates & /releasenotes.');
      await loadUpdates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to publish release.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold tracking-wider text-red-600 uppercase">
            Permanent Future Updates System
          </p>
          <h1 className="font-display text-2xl font-bold text-neutral-900">
            Releases, Roadmap & Feature Requests
          </h1>
          <p className="text-xs text-neutral-500">
            Track official KRISH GROUP RANKING PRO releases, vote on community feature requests, report bugs, and follow live implementation status. Synced with Telegram <code className="font-mono">/updates</code>, <code className="font-mono">/roadmap</code>, and <code className="font-mono">/feature_request</code>.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowPublishForm((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700"
            >
              <Rocket className="h-3.5 w-3.5" />
              {showPublishForm ? 'Close Publisher' : 'Publish Release'}
            </button>
          )}
          <button
            type="button"
            onClick={loadUpdates}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {data?.maintenanceMode?.enabled && (
        <div className="flex items-center gap-2.5 rounded-xl border border-red-300 bg-red-600 px-4 py-3 text-xs font-medium text-white">
          <Wrench className="h-4 w-4 shrink-0" />
          <span>
            <strong>Maintenance Announcement:</strong> {data.maintenanceMode.message}
          </span>
        </div>
      )}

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

      {/* Admin Release Publisher */}
      {isAdmin && showPublishForm && (
        <form
          onSubmit={handlePublishRelease}
          className="space-y-4 rounded-xl border border-red-200 bg-white p-5"
        >
          <div className="flex items-center gap-2 text-red-700">
            <Megaphone className="h-4.5 w-4.5" />
            <h2 className="font-display text-base font-bold text-neutral-900">
              Publish Official Platform Release (Admin)
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-700">
                Semantic Version
              </label>
              <input
                type="text"
                value={relVersion}
                onChange={(e) => setRelVersion(e.target.value)}
                placeholder="3.1.0"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-xs"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-700">
                Release Type
              </label>
              <select
                value={relType}
                onChange={(e) => setRelType(e.target.value as typeof relType)}
                className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-semibold"
              >
                <option value="major">Major</option>
                <option value="minor">Minor</option>
                <option value="patch">Patch</option>
                <option value="maintenance">Maintenance Announcement</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-700">
                Release Title
              </label>
              <input
                type="text"
                value={relTitle}
                onChange={(e) => setRelTitle(e.target.value)}
                placeholder="e.g. Scheduled Digest & Mobile Polish"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
                required
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-neutral-700">Summary</label>
            <input
              type="text"
              value={relSummary}
              onChange={(e) => setRelSummary(e.target.value)}
              placeholder="Concise summary of what changed in this release…"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
              required
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-neutral-700">
              Changelog Highlights (one item per line)
            </label>
            <textarea
              rows={4}
              value={relItemsText}
              onChange={(e) => setRelItemsText(e.target.value)}
              placeholder="Added automated weekly ranking digest&#10;Improved mobile broadcast preview"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
              required
            />
          </div>

          <div className="flex flex-wrap items-center gap-5 text-xs">
            <label className="inline-flex items-center gap-2 font-semibold">
              <input
                type="checkbox"
                checked={relNotifyUsers}
                onChange={(e) => setRelNotifyUsers(e.target.checked)}
                className="accent-red-600"
              />
              Send in-app update notification to all users
            </label>
            <label className="inline-flex items-center gap-2 font-semibold">
              <input
                type="checkbox"
                checked={relMaintenance}
                onChange={(e) => setRelMaintenance(e.target.checked)}
                className="accent-red-600"
              />
              Mark as Maintenance Announcement
            </label>
          </div>

          <button
            type="submit"
            disabled={busy === 'publish-release'}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            <Rocket className="h-3.5 w-3.5" />
            {busy === 'publish-release' ? 'Publishing…' : 'Publish Release Now'}
          </button>
        </form>
      )}

      {/* Main Split: Version History + Community Requests Board */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        {/* Left 2 Columns: Version History & Release Notes */}
        <div className="space-y-4 lg:col-span-2">
          <div className="rounded-xl border border-neutral-200 bg-white p-5">
            <div className="mb-4 flex items-center gap-2">
              <GitBranch className="h-4.5 w-4.5 text-red-600" />
              <h2 className="font-display text-base font-bold text-neutral-900">
                Version History & Release Notes
              </h2>
            </div>

            {!data || data.releases.length === 0 ? (
              <p className="text-xs text-neutral-500">No published releases yet.</p>
            ) : (
              <div className="space-y-4">
                {data.releases.map((rel, idx) => (
                  <div
                    key={rel.id}
                    className={`rounded-xl border p-4 ${
                      idx === 0
                        ? 'border-red-200 bg-red-50/30'
                        : 'border-neutral-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-red-600">
                          v{rel.version}
                        </span>
                        <span className="font-mono text-[10px] font-semibold text-neutral-500 uppercase">
                          {rel.releaseType}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-neutral-400">
                        {rel.publishedAt.slice(0, 10)}
                      </span>
                    </div>
                    <h3 className="mt-1.5 font-display text-sm font-bold text-neutral-900">
                      {rel.title}
                    </h3>
                    <p className="mt-1 text-xs text-neutral-600">{rel.summary}</p>
                    <ul className="mt-2.5 list-disc space-y-1 pl-4 text-xs text-neutral-700">
                      {rel.changelogItems.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right 3 Columns: Submit Request + Interactive Request Board */}
        <div className="space-y-6 lg:col-span-3">
          {/* Submit Feature Request / Bug Report */}
          <form
            onSubmit={handleCreateRequest}
            className="space-y-3 rounded-xl border border-neutral-200 bg-white p-5"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Plus className="h-4.5 w-4.5 text-red-600" />
                <h2 className="font-display text-base font-bold text-neutral-900">
                  Submit Feature Request, Bug Report or Improvement
                </h2>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <select
                value={reqType}
                onChange={(e) => setReqType(e.target.value as typeof reqType)}
                className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-semibold"
              >
                <option value="feature">Feature Request</option>
                <option value="improvement">Improvement</option>
                <option value="bug">Bug Report</option>
              </select>
              <select
                value={reqPriority}
                onChange={(e) => setReqPriority(e.target.value as typeof reqPriority)}
                className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-semibold"
              >
                <option value="normal">Normal Priority</option>
                <option value="high">High Priority</option>
                <option value="low">Low Priority</option>
              </select>
              <input
                type="text"
                value={reqTitle}
                onChange={(e) => setReqTitle(e.target.value)}
                placeholder="Short clear title…"
                maxLength={140}
                className="rounded-lg border border-neutral-300 px-3 py-2 text-xs sm:col-span-3"
                required
              />
            </div>

            <textarea
              rows={3}
              value={reqDesc}
              onChange={(e) => setReqDesc(e.target.value)}
              placeholder="Describe the feature, improvement, or reproduction steps for a bug…"
              maxLength={2000}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
              required
            />

            <div className="flex items-center justify-between">
              <span className="text-[11px] text-neutral-500">
                {user
                  ? 'Saved permanently to PostgreSQL for community voting & roadmap triage.'
                  : 'Sign in required to submit or upvote requests.'}
              </span>
              <button
                type="submit"
                disabled={busy === 'submit-req'}
                className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {busy === 'submit-req' ? 'Submitting…' : user ? 'Submit Request' : 'Sign In to Submit'}
              </button>
            </div>
          </form>

          {/* Filter Bar + Request Cards */}
          <div className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-neutral-900">
                Community Roadmap & Requests ({data?.requests.length ?? 0})
              </h2>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
              >
                <option value="all">All Types</option>
                <option value="feature">Features</option>
                <option value="improvement">Improvements</option>
                <option value="bug">Bug Reports</option>
              </select>
            </div>

            <div className="flex flex-wrap gap-1.5 border-b border-neutral-100 pb-3">
              {STATUS_OPTIONS.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold capitalize ${
                    statusFilter === st
                      ? 'bg-red-600 text-white'
                      : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200'
                  }`}
                >
                  {st.replace('_', ' ')}
                </button>
              ))}
            </div>

            {!data || data.requests.length === 0 ? (
              <p className="rounded-lg border border-dashed border-neutral-300 p-6 text-center text-xs text-neutral-500">
                No requests match this filter yet. Be the first to submit a suggestion above or via Telegram <code className="font-mono">/feature_request</code>.
              </p>
            ) : (
              <div className="space-y-3">
                {data.requests.map((req) => {
                  const TypeIcon =
                    req.requestType === 'bug'
                      ? Bug
                      : req.requestType === 'improvement'
                        ? Sparkles
                        : Lightbulb;
                  const statusStyle =
                    STATUS_COLORS[req.status] || STATUS_COLORS.submitted;

                  return (
                    <div
                      key={req.id}
                      className="flex gap-3 rounded-xl border border-neutral-200 p-4"
                    >
                      <button
                        type="button"
                        disabled={busy === `vote:${req.id}`}
                        onClick={() => handleVote(req.id)}
                        className="flex h-12 w-11 shrink-0 flex-col items-center justify-center rounded-lg border border-neutral-200 bg-neutral-50 text-neutral-800 hover:border-red-400 hover:bg-red-50 hover:text-red-700"
                        title="Upvote this request"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                        <span className="font-mono text-xs font-bold tabular-nums">
                          {req.votesCount}
                        </span>
                      </button>

                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <TypeIcon className="h-3.5 w-3.5 text-red-600" />
                            <h3 className="text-sm font-bold text-neutral-900">
                              #{req.id} · {req.title}
                            </h3>
                          </div>
                          <span
                            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${statusStyle}`}
                          >
                            {req.status.replace('_', ' ')}
                          </span>
                        </div>

                        <p className="text-xs leading-relaxed text-neutral-600">
                          {req.description}
                        </p>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-neutral-400">
                          <span>
                            {req.requestType.toUpperCase()} · Priority: {req.priority}
                            {req.targetVersion ? ` · Target v${req.targetVersion}` : ''} ·{' '}
                            {new Date(req.createdAt).toLocaleDateString()}
                          </span>

                          {isAdmin && (
                            <select
                              value={req.status}
                              disabled={busy === `status:${req.id}`}
                              onChange={(e) =>
                                handleAdminStatusChange(
                                  req.id,
                                  e.target.value as FeatureRequestRecord['status']
                                )
                              }
                              className="rounded border border-neutral-300 bg-white px-2 py-1 text-[11px] font-semibold text-neutral-800"
                            >
                              {STATUS_OPTIONS.filter((s) => s !== 'all').map((s) => (
                                <option key={s} value={s}>
                                  Set: {s.replace('_', ' ')}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
