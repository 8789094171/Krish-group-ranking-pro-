import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CloudUpload,
  Copy,
  Download,
  Edit3,
  KeyRound,
  Link2,
  Lock,
  Plus,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Slash,
  Trophy,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import {
  fetchGroupLinksStatsFromFirestore,
  syncGroupLinksBundleToFirestore,
  type GroupLinkMirrorPayload,
} from '../lib/firestore-group-links';

interface GroupOption {
  id: number;
  telegramChatId: string;
  title: string;
  username: string | null;
  memberCount: number;
}

interface ManagedLinkRow {
  id: number;
  telegramChatId: string;
  groupTitle: string;
  inviteLink: string;
  linkHash: string;
  name: string;
  creatorTelegramId: string;
  creatorUsername: string | null;
  creatorName: string;
  isPrimary: boolean;
  isCustom: boolean;
  isPrivate: boolean;
  createsJoinRequest: boolean;
  expireDate: string | null;
  memberLimit: number;
  usageCount: number;
  pendingJoinRequestCount: number;
  status: string;
  createdAt: string;
  redacted?: boolean;
}

interface TopInviterRow {
  telegramUserId: string;
  username: string | null;
  displayName: string;
  points: number;
  validInvites: number;
  dailyInvites: number;
  weeklyInvites: number;
  monthlyInvites: number;
}

interface InviteTrackRow {
  id: number;
  dedupKey: string;
  inviteLink: string;
  linkHash: string;
  linkName: string;
  inviterName: string;
  invitedUserId: string;
  invitedName: string;
  eventType: string;
  isDuplicateOrSpam: boolean;
  spamReason: string | null;
  pointsAwarded: number;
  joinedAt: string;
}

interface LinkActivityLogRow {
  id: number;
  action: string;
  actorName: string;
  targetLink: string | null;
  createdAt: string;
}

interface OverviewResponse {
  groups: GroupOption[];
  selectedGroup: GroupOption | null;
  canManage: boolean;
  stats: {
    totalInvites: number;
    today: number;
    weekly: number;
    monthly: number;
    spamBlockedCount: number;
    activeLinksCount: number;
    topInviters: TopInviterRow[];
  };
  links: ManagedLinkRow[];
  recentTracking: InviteTrackRow[];
  activityLogs: LinkActivityLogRow[];
}

type QrTheme = 'gold' | 'purple' | 'dark' | 'classic';
type DataTab = 'links' | 'leaderboard' | 'history' | 'logs';

export const GroupLinksPage: React.FC = () => {
  const { user, getIdToken } = useAuth();
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const [qrTheme, setQrTheme] = useState<QrTheme>('gold');
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<DataTab>('links');
  const [modePanel, setModePanel] = useState<'create' | 'custom' | 'edit'>('create');

  // Create form
  const [linkLabel, setLinkLabel] = useState('');
  const [expireHours, setExpireHours] = useState('');
  const [memberLimit, setMemberLimit] = useState('');
  const [createsJoinRequest, setCreatesJoinRequest] = useState(false);
  const [isPrivateLink, setIsPrivateLink] = useState(false);

  // Set custom link form
  const [customUrl, setCustomUrl] = useState('');
  const [customLabel, setCustomLabel] = useState('');
  const [customPrivate, setCustomPrivate] = useState(false);

  // Edit existing link form
  const [editingLink, setEditingLink] = useState<ManagedLinkRow | null>(null);
  const [editName, setEditName] = useState('');
  const [editMemberLimit, setEditMemberLimit] = useState('');
  const [editPrivate, setEditPrivate] = useState(false);

  // Firestore mirror summary
  const [firestoreSummary, setFirestoreSummary] = useState<{
    totalInvites: number;
    todayInvites: number;
    activeLinks: number;
  } | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);

  const loadOverview = useCallback(
    async (groupIdOverride?: number | null) => {
      setLoading(true);
      setError(null);
      try {
        const token = user ? await getIdToken().catch(() => null) : null;
        const targetId = groupIdOverride !== undefined ? groupIdOverride : selectedGroupId;
        const query = targetId ? `?groupId=${targetId}` : '';
        const res = await apiRequest<OverviewResponse>(`/api/group-links/overview${query}`, {
          token,
        });
        setData(res);
        if (res.selectedGroup && res.selectedGroup.id !== selectedGroupId) {
          setSelectedGroupId(res.selectedGroup.id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load group link overview.');
      } finally {
        setLoading(false);
      }
    },
    [user, getIdToken, selectedGroupId]
  );

  const loadQrPreview = useCallback(
    async (groupId: number, theme: QrTheme) => {
      setQrLoading(true);
      try {
        const token = user ? await getIdToken().catch(() => null) : null;
        const res = await apiRequest<{ dataUrl?: string }>(
          `/api/group-links/qr?groupId=${groupId}&theme=${theme}`,
          { token }
        );
        setQrDataUrl(res.dataUrl || null);
      } catch {
        setQrDataUrl(null);
      } finally {
        setQrLoading(false);
      }
    },
    [user, getIdToken]
  );

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    const gid = data?.selectedGroup?.id;
    const tgChatId = data?.selectedGroup?.telegramChatId;
    if (!gid) {
      setQrDataUrl(null);
      return;
    }
    loadQrPreview(gid, qrTheme);
    if (tgChatId) {
      fetchGroupLinksStatsFromFirestore(tgChatId)
        .then((fsStats) => setFirestoreSummary(fsStats))
        .catch(() => setFirestoreSummary(null));
    }
  }, [data?.selectedGroup?.id, data?.selectedGroup?.telegramChatId, qrTheme, loadQrPreview]);

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setError('Clipboard copy failed in this browser.');
    }
  };

  const handleCreateLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data?.selectedGroup) return;
    setActionBusy(true);
    setError(null);
    setStatusNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/group-links/create', {
        method: 'POST',
        token,
        body: JSON.stringify({
          groupId: data.selectedGroup.id,
          name: linkLabel.trim() || undefined,
          expireHours: expireHours.trim() ? Number(expireHours) : undefined,
          memberLimit:
            !createsJoinRequest && memberLimit.trim() ? Number(memberLimit) : undefined,
          createsJoinRequest,
          isPrivate: isPrivateLink,
        }),
      });
      setLinkLabel('');
      setExpireHours('');
      setMemberLimit('');
      setStatusNotice('New tracked invite link created via Telegram Bot API.');
      await loadOverview(data.selectedGroup.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create group invite link.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSetCustomLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data?.selectedGroup) return;
    setActionBusy(true);
    setError(null);
    setStatusNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/group-links/set', {
        method: 'POST',
        token,
        body: JSON.stringify({
          groupId: data.selectedGroup.id,
          inviteLink: customUrl.trim(),
          name: customLabel.trim() || 'Custom Group Link',
          isPrivate: customPrivate,
        }),
      });
      setCustomUrl('');
      setCustomLabel('');
      setStatusNotice('Custom invite link saved and activated.');
      await loadOverview(data.selectedGroup.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save custom invite link.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRefreshLink = async () => {
    if (!data?.selectedGroup) return;
    setActionBusy(true);
    setError(null);
    setStatusNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/group-links/refresh', {
        method: 'POST',
        token,
        body: JSON.stringify({
          groupId: data.selectedGroup.id,
        }),
      });
      setStatusNotice('Previous active links revoked and replaced with a fresh tracked link.');
      await loadOverview(data.selectedGroup.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to refresh invite link.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRevokeLink = async (linkId?: number) => {
    if (!data?.selectedGroup) return;
    setActionBusy(true);
    setError(null);
    setStatusNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/group-links/revoke', {
        method: 'POST',
        token,
        body: JSON.stringify({
          groupId: data.selectedGroup.id,
          linkId,
        }),
      });
      setStatusNotice('Selected invite link revoked in Telegram & database.');
      await loadOverview(data.selectedGroup.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke invite link.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data?.selectedGroup || !editingLink) return;
    setActionBusy(true);
    setError(null);
    setStatusNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/group-links/edit', {
        method: 'POST',
        token,
        body: JSON.stringify({
          groupId: data.selectedGroup.id,
          linkId: editingLink.id,
          name: editName.trim() || undefined,
          memberLimit: editMemberLimit.trim() ? Number(editMemberLimit) : undefined,
          isPrivate: editPrivate,
        }),
      });
      setEditingLink(null);
      setModePanel('create');
      setStatusNotice('Invite link properties updated.');
      await loadOverview(data.selectedGroup.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to edit invite link.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSyncToFirestore = async () => {
    if (!data?.selectedGroup) return;
    setSyncBusy(true);
    setError(null);
    setStatusNotice(null);
    try {
      const token = await getIdToken();
      const bundle = await apiRequest<GroupLinkMirrorPayload>(
        `/api/group-links/firestore-mirror-bundle?groupId=${data.selectedGroup.id}`,
        { token }
      );
      const result = await syncGroupLinksBundleToFirestore(bundle);
      const updatedStats = await fetchGroupLinksStatsFromFirestore(data.selectedGroup.telegramChatId);
      setFirestoreSummary(updatedStats);
      setStatusNotice(
        `Synced ${result.syncedDocs} documents across ${result.syncedCollections} Firebase collections.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Firebase sync failed.');
    } finally {
      setSyncBusy(false);
    }
  };

  const primaryActiveLink =
    data?.links.find((l) => l.status === 'active' && !l.redacted) ||
    data?.links.find((l) => l.status === 'active') ||
    null;

  return (
    <div className="space-y-6">
      {/* Header Workbench Bar */}
      <section className="glass-panel rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <p className="text-xs font-medium tracking-wide text-amber-300">
              KRISH GROUP RANKING PRO · Invite Management &amp; Referral Analytics
            </p>
            <h1 className="mt-1 font-display text-2xl font-bold text-white sm:text-3xl">
              Group Link System Dashboard
            </h1>
            {data?.selectedGroup && (
              <p className="mt-1.5 text-xs text-zinc-400 tabular-nums">
                {data.selectedGroup.title} · Chat ID {data.selectedGroup.telegramChatId}
                {data.selectedGroup.username ? ` · @${data.selectedGroup.username}` : ''}
                {firestoreSummary
                  ? ` · Firebase Mirror Verified (${firestoreSummary.totalInvites} invites)`
                  : ''}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {data && data.groups.length > 0 && (
              <select
                value={data.selectedGroup?.id || ''}
                onChange={(e) => {
                  const id = Number(e.target.value);
                  setSelectedGroupId(id);
                  loadOverview(id);
                }}
                aria-label="Select Telegram group"
                className="glass-input min-w-[200px] rounded-xl px-3 py-2 text-xs font-medium"
              >
                {data.groups.map((g) => (
                  <option key={g.id} value={g.id} className="bg-[#0b0b12] text-white">
                    {g.title} ({g.memberCount} members)
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              disabled={loading}
              onClick={() => loadOverview()}
              className="glass-btn-secondary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-semibold"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            {data?.canManage && (
              <button
                type="button"
                disabled={syncBusy}
                onClick={handleSyncToFirestore}
                className="glass-btn-primary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-bold"
              >
                <CloudUpload className="h-3.5 w-3.5" />
                {syncBusy ? 'Syncing…' : 'Sync to Firebase'}
              </button>
            )}
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {statusNotice && (
        <div className="rounded-xl border border-amber-400/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-200">
          {statusNotice}
        </div>
      )}

      {/* KPI Metrics Strip */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="glass-panel rounded-xl p-4">
          <p className="text-xs text-zinc-400">Total Members</p>
          <p className="mt-1 font-mono text-xl font-bold text-white tabular-nums">
            {(data?.selectedGroup?.memberCount ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="glass-panel rounded-xl p-4">
          <p className="text-xs text-zinc-400">Active Links</p>
          <p className="mt-1 font-mono text-xl font-bold text-amber-300 tabular-nums">
            {(data?.stats.activeLinksCount ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="glass-panel rounded-xl p-4">
          <p className="text-xs text-zinc-400">Total Invites</p>
          <p className="mt-1 font-mono text-xl font-bold text-white tabular-nums">
            {(data?.stats.totalInvites ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="glass-panel rounded-xl p-4">
          <p className="text-xs text-zinc-400">Today</p>
          <p className="mt-1 font-mono text-xl font-bold text-sky-300 tabular-nums">
            {(data?.stats.today ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="glass-panel rounded-xl p-4">
          <p className="text-xs text-zinc-400">Weekly / Monthly</p>
          <p className="mt-1 font-mono text-xl font-bold text-purple-300 tabular-nums">
            {(data?.stats.weekly ?? 0).toLocaleString()} / {(data?.stats.monthly ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="glass-panel rounded-xl p-4">
          <p className="text-xs text-zinc-400">Spam Blocked</p>
          <p className="mt-1 font-mono text-xl font-bold text-rose-300 tabular-nums">
            {(data?.stats.spamBlockedCount ?? 0).toLocaleString()}
          </p>
        </div>
      </section>

      {/* Main Split: QR + Active Invite Link + Link Controls */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Active Link + QR Code Studio */}
        <div className="glass-panel flex flex-col justify-between rounded-2xl p-5 lg:col-span-5">
          <div>
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-display text-lg font-bold text-white">
                Active Invite Link &amp; QR Code
              </h2>
              {data?.canManage && primaryActiveLink && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleRefreshLink}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/25"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh Link
                </button>
              )}
            </div>

            <div className="mt-4 rounded-xl border border-white/10 bg-[#0b0b12] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] text-zinc-400">
                    {primaryActiveLink
                      ? `${primaryActiveLink.name || 'Group Invite'} · ${primaryActiveLink.usageCount} joins`
                      : 'No active link stored yet'}
                  </p>
                  <p className="mt-1 truncate font-mono text-xs text-amber-200">
                    {primaryActiveLink
                      ? primaryActiveLink.inviteLink
                      : 'Admins can create or save a link on the right panel.'}
                  </p>
                </div>
                {primaryActiveLink && !primaryActiveLink.redacted && (
                  <button
                    type="button"
                    onClick={() => handleCopy(primaryActiveLink.inviteLink, 'primary')}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10"
                  >
                    {copiedId === 'primary' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Copy
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            {/* QR Code Display */}
            <div className="mt-5 flex flex-col items-center rounded-xl border border-white/10 bg-[#08080e] p-4">
              {qrLoading ? (
                <div className="flex h-48 w-48 items-center justify-center text-xs text-zinc-400">
                  Generating QR…
                </div>
              ) : qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt="Group Invite QR Code"
                  referrerPolicy="no-referrer"
                  className="h-48 w-48 rounded-lg border border-amber-400/30 object-contain"
                />
              ) : (
                <div className="flex h-48 w-48 flex-col items-center justify-center gap-2 text-center text-xs text-zinc-500">
                  <QrCode className="h-8 w-8 text-zinc-600" />
                  <span>
                    {primaryActiveLink?.redacted
                      ? 'Private link QR is hidden from non-admins'
                      : 'Create or select an active link to render QR'}
                  </span>
                </div>
              )}

              <div className="mt-4 flex w-full flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 rounded-lg bg-white/5 p-1">
                  {(['gold', 'purple', 'dark', 'classic'] as QrTheme[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setQrTheme(t)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize whitespace-nowrap transition-colors ${
                        qrTheme === t
                          ? 'bg-amber-400 text-black'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>

                {data?.selectedGroup && qrDataUrl && (
                  <a
                    href={`/api/group-links/qr?groupId=${data.selectedGroup.id}&theme=${qrTheme}&format=png`}
                    download={`group-link-qr-${data.selectedGroup.id}.png`}
                    className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download PNG
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Right: Link Creation / Custom Link / Edit Workbench */}
        <div className="glass-panel rounded-2xl p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
            <h2 className="font-display text-lg font-bold text-white">Link Management Studio</h2>
            <div className="flex items-center gap-1 rounded-lg bg-white/5 p-1">
              <button
                type="button"
                onClick={() => setModePanel('create')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  modePanel === 'create' ? 'bg-amber-400 text-black' : 'text-zinc-400 hover:text-white'
                }`}
              >
                Create Tracked Link
              </button>
              <button
                type="button"
                onClick={() => setModePanel('custom')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  modePanel === 'custom' ? 'bg-amber-400 text-black' : 'text-zinc-400 hover:text-white'
                }`}
              >
                Save Custom Link
              </button>
              {editingLink && (
                <button
                  type="button"
                  onClick={() => setModePanel('edit')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    modePanel === 'edit' ? 'bg-amber-400 text-black' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  Edit Selected
                </button>
              )}
            </div>
          </div>

          {!data?.canManage ? (
            <div className="mt-5 rounded-xl border border-amber-400/25 bg-[#0c0c14] p-5 text-xs text-zinc-300">
              <div className="flex items-start gap-3">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <div>
                  <p className="font-semibold text-white">Administrator Permissions Required</p>
                  <p className="mt-1 leading-relaxed text-zinc-400">
                    Sign in with a platform administrator or group owner account to create, edit,
                    refresh, revoke, or export private Telegram invite links from the web console.
                    In Telegram, group admins can run <code>/link</code>, <code>/setlink</code>,{' '}
                    <code>/linkrefresh</code>, and <code>/linkrevoke</code> directly.
                  </p>
                </div>
              </div>
            </div>
          ) : modePanel === 'create' ? (
            <form onSubmit={handleCreateLink} className="mt-5 space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Campaign / Link Label
                  </label>
                  <input
                    type="text"
                    maxLength={32}
                    value={linkLabel}
                    onChange={(e) => setLinkLabel(e.target.value)}
                    placeholder="e.g. YouTube Promo Link"
                    className="glass-input w-full rounded-xl px-3.5 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Expiry Duration (Hours, optional)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={8760}
                    value={expireHours}
                    onChange={(e) => setExpireHours(e.target.value)}
                    placeholder="Leave empty for no expiry"
                    className="glass-input w-full rounded-xl px-3.5 py-2 text-xs tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Max Member Limit (optional)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={99999}
                    disabled={createsJoinRequest}
                    value={memberLimit}
                    onChange={(e) => setMemberLimit(e.target.value)}
                    placeholder={createsJoinRequest ? 'Disabled in Approval mode' : 'e.g. 500'}
                    className="glass-input w-full rounded-xl px-3.5 py-2 text-xs tabular-nums disabled:opacity-50"
                  />
                </div>

                <div className="flex flex-col justify-end gap-2.5 pt-2">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                    <input
                      type="checkbox"
                      checked={createsJoinRequest}
                      onChange={(e) => setCreatesJoinRequest(e.target.checked)}
                      className="rounded border-white/20 bg-transparent text-amber-400"
                    />
                    Require Admin Join Request Approval
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                    <input
                      type="checkbox"
                      checked={isPrivateLink}
                      onChange={(e) => setIsPrivateLink(e.target.checked)}
                      className="rounded border-white/20 bg-transparent text-amber-400"
                    />
                    Mark as Private Link (Hide URL from non-admins)
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
                <p className="text-xs text-zinc-400">
                  Calls Telegram Bot API <code>createChatInviteLink</code> &amp; tracks every join.
                </p>
                <button
                  type="submit"
                  disabled={actionBusy}
                  className="glass-btn-primary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-5 py-2 text-xs font-bold"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {actionBusy ? 'Creating…' : 'Create Invite Link'}
                </button>
              </div>
            </form>
          ) : modePanel === 'custom' ? (
            <form onSubmit={handleSetCustomLink} className="mt-5 space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                  Telegram Invite Link URL
                </label>
                <input
                  type="text"
                  required
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  placeholder="https://t.me/+AbCdEfGhIjKlMnOp"
                  className="glass-input w-full rounded-xl px-3.5 py-2 font-mono text-xs"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                    Label
                  </label>
                  <input
                    type="text"
                    maxLength={48}
                    value={customLabel}
                    onChange={(e) => setCustomLabel(e.target.value)}
                    placeholder="Official Group Link"
                    className="glass-input w-full rounded-xl px-3.5 py-2 text-xs"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                    <input
                      type="checkbox"
                      checked={customPrivate}
                      onChange={(e) => setCustomPrivate(e.target.checked)}
                      className="rounded border-white/20 bg-transparent text-amber-400"
                    />
                    Private Admin-Only Link
                  </label>
                </div>
              </div>

              <div className="flex justify-end border-t border-white/10 pt-4">
                <button
                  type="submit"
                  disabled={actionBusy}
                  className="glass-btn-primary inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-5 py-2 text-xs font-bold"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  {actionBusy ? 'Saving…' : 'Save Custom Link'}
                </button>
              </div>
            </form>
          ) : (
            editingLink && (
              <form onSubmit={handleSaveEdit} className="mt-5 space-y-4">
                <p className="font-mono text-xs text-amber-300">
                  Editing Hash: {editingLink.linkHash}
                </p>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                      Link Label
                    </label>
                    <input
                      type="text"
                      maxLength={32}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="glass-input w-full rounded-xl px-3.5 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                      Member Limit (0 = Unlimited)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={99999}
                      value={editMemberLimit}
                      onChange={(e) => setEditMemberLimit(e.target.value)}
                      className="glass-input w-full rounded-xl px-3.5 py-2 text-xs tabular-nums"
                    />
                  </div>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                  <input
                    type="checkbox"
                    checked={editPrivate}
                    onChange={(e) => setEditPrivate(e.target.checked)}
                    className="rounded border-white/20 bg-transparent text-amber-400"
                  />
                  Private Admin-Only Visibility
                </label>
                <div className="flex justify-end gap-2 border-t border-white/10 pt-4">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingLink(null);
                      setModePanel('create');
                    }}
                    className="glass-btn-secondary rounded-xl px-4 py-2 text-xs font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={actionBusy}
                    className="glass-btn-primary rounded-xl px-5 py-2 text-xs font-bold"
                  >
                    Save Changes
                  </button>
                </div>
              </form>
            )
          )}

          {/* Telegram Commands Quick Reference */}
          <div className="mt-6 border-t border-white/10 pt-4">
            <p className="text-xs font-medium text-zinc-300">Bot Commands</p>
            <p className="mt-1.5 font-mono text-[11px] leading-relaxed text-zinc-400">
              /link · /setlink · /linkinfo · /linkrefresh · /linkrevoke · /linkstats · /linkqr · /linklist · /linkhelp
            </p>
          </div>
        </div>
      </section>

      {/* Tabbed Data Tables */}
      <section className="glass-panel rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-white/5 p-1">
            {(
              [
                { id: 'links', label: 'Invite Links', icon: Link2 },
                { id: 'leaderboard', label: 'Top Inviters', icon: Trophy },
                { id: 'history', label: 'Invite Tracking', icon: Users },
                { id: 'logs', label: 'Security & Activity Logs', icon: ShieldAlert },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    activeTab === tab.id
                      ? 'bg-amber-400 text-black'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {activeTab === 'links' && (
          <div className="mt-4 overflow-x-auto">
            {!data || data.links.length === 0 ? (
              <p className="py-10 text-center text-xs text-zinc-400">
                No invite links tracked yet for this group. Use Create Invite Link above or run /link in Telegram.
              </p>
            ) : (
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 text-zinc-400">
                    <th className="py-2.5 pr-4 font-medium">Label &amp; Link</th>
                    <th className="py-2.5 pr-4 font-medium">Creator</th>
                    <th className="py-2.5 pr-4 text-right font-medium">Joins / Limit</th>
                    <th className="py-2.5 pr-4 font-medium">Status</th>
                    <th className="py-2.5 pr-4 font-medium">Expires</th>
                    {data.canManage && <th className="py-2.5 text-right font-medium">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {data.links.map((link) => (
                    <tr key={link.id} className="hover:bg-white/[0.02]">
                      <td className="py-3 pr-4">
                        <p className="font-semibold text-white">
                          {link.name || 'Group Invite Link'}
                          {link.isPrivate ? ' · Private' : ''}
                          {link.createsJoinRequest ? ' · Approval' : ''}
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-amber-200/90">
                          {link.inviteLink}
                        </p>
                      </td>
                      <td className="py-3 pr-4 text-zinc-300">{link.creatorName || 'Admin'}</td>
                      <td className="py-3 pr-4 text-right font-mono text-white tabular-nums">
                        {link.usageCount.toLocaleString()} /{' '}
                        {link.memberLimit > 0 ? link.memberLimit.toLocaleString() : '∞'}
                      </td>
                      <td className="py-3 pr-4">
                        <span
                          className={`text-xs font-semibold capitalize ${
                            link.status === 'active'
                              ? 'text-emerald-400'
                              : link.status === 'revoked'
                                ? 'text-rose-400'
                                : 'text-amber-400'
                          }`}
                        >
                          {link.status}
                        </span>
                      </td>
                      <td className="py-3 pr-4 font-mono text-[11px] text-zinc-400 tabular-nums">
                        {link.expireDate ? new Date(link.expireDate).toLocaleDateString() : 'Never'}
                      </td>
                      {data.canManage && (
                        <td className="py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {!link.redacted && (
                              <button
                                type="button"
                                onClick={() => handleCopy(link.inviteLink, String(link.id))}
                                title="Copy link"
                                className="rounded-lg border border-white/10 p-1.5 text-zinc-300 hover:bg-white/10"
                              >
                                {copiedId === String(link.id) ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                            {link.status === 'active' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingLink(link);
                                    setEditName(link.name);
                                    setEditMemberLimit(String(link.memberLimit || 0));
                                    setEditPrivate(link.isPrivate);
                                    setModePanel('edit');
                                  }}
                                  title="Edit link"
                                  className="rounded-lg border border-white/10 p-1.5 text-zinc-300 hover:bg-white/10"
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={actionBusy}
                                  onClick={() => handleRevokeLink(link.id)}
                                  title="Revoke link"
                                  className="rounded-lg border border-rose-500/30 p-1.5 text-rose-300 hover:bg-rose-500/15"
                                >
                                  <Slash className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {activeTab === 'leaderboard' && (
          <div className="mt-4 overflow-x-auto">
            {!data || data.stats.topInviters.length === 0 ? (
              <p className="py-10 text-center text-xs text-zinc-400">
                No referral leaderboard entries yet. Members earn +10 points when peers join via their link.
              </p>
            ) : (
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 text-zinc-400">
                    <th className="py-2.5 pr-4 font-medium">Rank</th>
                    <th className="py-2.5 pr-4 font-medium">Member</th>
                    <th className="py-2.5 pr-4 text-right font-medium">Today</th>
                    <th className="py-2.5 pr-4 text-right font-medium">Weekly</th>
                    <th className="py-2.5 pr-4 text-right font-medium">Monthly</th>
                    <th className="py-2.5 pr-4 text-right font-medium">Valid Invites</th>
                    <th className="py-2.5 text-right font-medium">Referral Points</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {data.stats.topInviters.map((inv, idx) => (
                    <tr key={inv.telegramUserId} className="hover:bg-white/[0.02]">
                      <td className="py-3 pr-4 font-mono font-bold text-amber-300 tabular-nums">
                        #{idx + 1}
                      </td>
                      <td className="py-3 pr-4">
                        <p className="font-semibold text-white">{inv.displayName}</p>
                        <p className="text-[11px] text-zinc-400">
                          {inv.username ? `@${inv.username}` : `ID ${inv.telegramUserId}`}
                        </p>
                      </td>
                      <td className="py-3 pr-4 text-right font-mono text-zinc-300 tabular-nums">
                        {inv.dailyInvites}
                      </td>
                      <td className="py-3 pr-4 text-right font-mono text-zinc-300 tabular-nums">
                        {inv.weeklyInvites}
                      </td>
                      <td className="py-3 pr-4 text-right font-mono text-zinc-300 tabular-nums">
                        {inv.monthlyInvites}
                      </td>
                      <td className="py-3 pr-4 text-right font-mono font-semibold text-white tabular-nums">
                        {inv.validInvites.toLocaleString()}
                      </td>
                      <td className="py-3 text-right font-mono font-bold text-amber-300 tabular-nums">
                        {inv.points.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {activeTab === 'history' && (
          <div className="mt-4 overflow-x-auto">
            {!data || data.recentTracking.length === 0 ? (
              <p className="py-10 text-center text-xs text-zinc-400">
                No invite join events recorded yet. Events populate automatically on ChatMemberUpdated.
              </p>
            ) : (
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 text-zinc-400">
                    <th className="py-2.5 pr-4 font-medium">Joined Member</th>
                    <th className="py-2.5 pr-4 font-medium">Invite Link</th>
                    <th className="py-2.5 pr-4 font-medium">Inviter</th>
                    <th className="py-2.5 pr-4 font-medium">Verification</th>
                    <th className="py-2.5 pr-4 text-right font-medium">Points</th>
                    <th className="py-2.5 text-right font-medium">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {data.recentTracking.map((tr) => (
                    <tr key={tr.id} className="hover:bg-white/[0.02]">
                      <td className="py-3 pr-4 font-semibold text-white">{tr.invitedName}</td>
                      <td className="py-3 pr-4">
                        <p className="text-zinc-300">{tr.linkName || tr.linkHash}</p>
                        <p className="font-mono text-[11px] text-zinc-500">{tr.inviteLink}</p>
                      </td>
                      <td className="py-3 pr-4 text-zinc-300">{tr.inviterName}</td>
                      <td className="py-3 pr-4">
                        <span
                          className={`font-medium ${
                            tr.isDuplicateOrSpam ? 'text-rose-400' : 'text-emerald-400'
                          }`}
                        >
                          {tr.isDuplicateOrSpam
                            ? `Blocked (${tr.spamReason || 'spam'})`
                            : 'Verified Join'}
                        </span>
                      </td>
                      <td className="py-3 pr-4 text-right font-mono text-amber-300 tabular-nums">
                        +{tr.pointsAwarded}
                      </td>
                      <td className="py-3 text-right font-mono text-[11px] text-zinc-400 tabular-nums">
                        {new Date(tr.joinedAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {activeTab === 'logs' && (
          <div className="mt-4 overflow-x-auto">
            {!data || data.activityLogs.length === 0 ? (
              <p className="py-10 text-center text-xs text-zinc-400">
                No security or activity logs recorded yet.
              </p>
            ) : (
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 text-zinc-400">
                    <th className="py-2.5 pr-4 font-medium">Event Action</th>
                    <th className="py-2.5 pr-4 font-medium">Actor</th>
                    <th className="py-2.5 pr-4 font-medium">Target Link</th>
                    <th className="py-2.5 text-right font-medium">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {data.activityLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-white/[0.02]">
                      <td className="py-3 pr-4">
                        <span className="inline-flex items-center gap-1.5 font-mono text-amber-200">
                          <KeyRound className="h-3 w-3 text-amber-400" />
                          {log.action}
                        </span>
                      </td>
                      <td className="py-3 pr-4 text-zinc-300">{log.actorName}</td>
                      <td className="py-3 pr-4 font-mono text-[11px] text-zinc-400">
                        {log.targetLink || '—'}
                      </td>
                      <td className="py-3 text-right font-mono text-[11px] text-zinc-400 tabular-nums">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
