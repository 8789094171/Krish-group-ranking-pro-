import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Crown,
  History,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface FreeGroupSummary {
  id: number;
  title: string;
  telegramChatId: string;
  username: string | null;
  memberCount: number;
  botStatus: string;
  activeFreeCount: number;
}

interface ActiveFreeMember {
  id: number;
  telegramUserId: string;
  firstName: string;
  lastName: string | null;
  username: string | null;
  fullName: string;
  grantedByTelegramId: string | null;
  grantedByName: string;
  note: string | null;
  isActive: boolean;
  permissionStatus: 'ALL FREE Active';
  createdAt: string;
  updatedAt: string;
}

interface SearchableGroupMember {
  telegramUserId: string;
  firstName: string;
  lastName: string | null;
  username: string | null;
  isAdmin: boolean;
  status: string;
  messageCount: number;
  lastSeenAt: string;
  isAllFree: boolean;
  permissionStatus: 'ALL FREE Active' | 'Standard Member';
}

interface FreeActivityLog {
  id: number;
  telegramUserId: string;
  targetName: string;
  targetUsername: string | null;
  action: 'grant' | 'revoke';
  actorName: string;
  actorTelegramId: string | null;
  source: 'telegram' | 'dashboard';
  reason: string | null;
  createdAt: string;
}

interface FreeGroupSnapshot {
  group: {
    id: number;
    title: string;
    telegramChatId: string;
    username: string | null;
    memberCount: number;
    botStatus: string;
    isActive: boolean;
  };
  activeFreeCount: number;
  activeFreeMembers: ActiveFreeMember[];
  searchableMembers: SearchableGroupMember[];
  activityLogs: FreeActivityLog[];
}

interface AllFreeDashboardPageProps {
  initialGroupId?: number | null;
  onNavigateAuth: () => void;
  onNavigateGroups: () => void;
}

export const AllFreeDashboardPage: React.FC<AllFreeDashboardPageProps> = ({
  initialGroupId = null,
  onNavigateAuth,
  onNavigateGroups,
}) => {
  const { user, loading: authLoading, getIdToken } = useAuth();

  const [groupsList, setGroupsList] = useState<FreeGroupSummary[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(initialGroupId);
  const [snapshot, setSnapshot] = useState<FreeGroupSnapshot | null>(null);

  const [groupsLoading, setGroupsLoading] = useState(true);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [targetUserInput, setTargetUserInput] = useState('');
  const [targetNameInput, setTargetNameInput] = useState('');
  const [noteInput, setNoteInput] = useState('');

  const [selectedMemberPreview, setSelectedMemberPreview] = useState<{
    name: string;
    telegramUserId: string;
    username: string | null;
    isAllFree: boolean;
  } | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAuthorizedGroups = useCallback(async () => {
    if (!user) {
      setGroupsList([]);
      setGroupsLoading(false);
      return;
    }
    setGroupsLoading(true);
    setError(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ groups: FreeGroupSummary[] }>('/api/free-manager/groups', {
        token,
        requireAuth: true,
      });
      const list = res.groups || [];
      setGroupsList(list);

      setSelectedGroupId((prev) => {
        if (initialGroupId && list.some((g) => g.id === initialGroupId)) {
          return initialGroupId;
        }
        if (prev && list.some((g) => g.id === prev)) {
          return prev;
        }
        return list.length > 0 ? list[0].id : null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load authorized groups.');
    } finally {
      setGroupsLoading(false);
    }
  }, [user, getIdToken, initialGroupId]);

  const loadGroupSnapshot = useCallback(
    async (groupId: number, q: string) => {
      if (!user || !groupId) return;
      setSnapshotLoading(true);
      setError(null);
      try {
        const token = await getIdToken();
        const encoded = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
        const res = await apiRequest<FreeGroupSnapshot>(
          `/api/free-manager/groups/${groupId}${encoded}`,
          { token, requireAuth: true }
        );
        setSnapshot(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load ALL FREE group data.');
      } finally {
        setSnapshotLoading(false);
      }
    },
    [user, getIdToken]
  );

  useEffect(() => {
    if (!authLoading) {
      loadAuthorizedGroups();
    }
  }, [authLoading, loadAuthorizedGroups]);

  useEffect(() => {
    if (!selectedGroupId || !user) {
      setSnapshot(null);
      return;
    }
    const timer = window.setTimeout(() => {
      loadGroupSnapshot(selectedGroupId, searchQuery);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [selectedGroupId, searchQuery, user, loadGroupSnapshot]);

  // Synchronize selectedMemberPreview status whenever snapshot or targetUserInput changes
  const activeTargetPreview = useMemo(() => {
    const cleanInput = targetUserInput.trim();
    const cleanLower = cleanInput.replace(/^@/, '').toLowerCase();

    if (snapshot) {
      const activeMatch = snapshot.activeFreeMembers.find(
        (m) =>
          m.telegramUserId === cleanInput ||
          (cleanLower && m.username?.toLowerCase() === cleanLower)
      );
      if (activeMatch) {
        return {
          name: activeMatch.fullName,
          telegramUserId: activeMatch.telegramUserId,
          username: activeMatch.username,
          isAllFree: true,
        };
      }

      const memberMatch = snapshot.searchableMembers.find(
        (m) =>
          m.telegramUserId === cleanInput ||
          (cleanLower && m.username?.toLowerCase() === cleanLower)
      );
      if (memberMatch) {
        const fullName = [memberMatch.firstName, memberMatch.lastName].filter(Boolean).join(' ').trim();
        return {
          name: fullName || memberMatch.firstName || 'Member',
          telegramUserId: memberMatch.telegramUserId,
          username: memberMatch.username,
          isAllFree: memberMatch.isAllFree,
        };
      }
    }

    if (cleanInput) {
      return {
        name: targetNameInput.trim() || (cleanInput.startsWith('@') ? cleanInput : `Member ${cleanInput}`),
        telegramUserId: cleanInput,
        username: cleanInput.startsWith('@') ? cleanInput.slice(1) : null,
        isAllFree: false,
      };
    }

    if (selectedMemberPreview && snapshot) {
      const stillActive = snapshot.activeFreeMembers.some(
        (m) => m.telegramUserId === selectedMemberPreview.telegramUserId
      );
      return { ...selectedMemberPreview, isAllFree: stillActive };
    }

    const firstActive = snapshot?.activeFreeMembers[0];
    if (firstActive) {
      return {
        name: firstActive.fullName,
        telegramUserId: firstActive.telegramUserId,
        username: firstActive.username,
        isAllFree: true,
      };
    }

    const firstObserved = snapshot?.searchableMembers[0];
    if (firstObserved) {
      return {
        name:
          [firstObserved.firstName, firstObserved.lastName].filter(Boolean).join(' ').trim() ||
          'Member',
        telegramUserId: firstObserved.telegramUserId,
        username: firstObserved.username,
        isAllFree: firstObserved.isAllFree,
      };
    }

    return null;
  }, [snapshot, targetUserInput, targetNameInput, selectedMemberPreview]);

  const handleSelectMember = (member: {
    telegramUserId: string;
    firstName: string;
    lastName?: string | null;
    username?: string | null;
    isAllFree: boolean;
  }) => {
    const fullName = [member.firstName, member.lastName].filter(Boolean).join(' ').trim() || 'Member';
    setTargetUserInput(member.telegramUserId);
    setTargetNameInput(fullName);
    setSelectedMemberPreview({
      name: fullName,
      telegramUserId: member.telegramUserId,
      username: member.username || null,
      isAllFree: member.isAllFree,
    });
    setNotice(null);
    setError(null);
  };

  const handleGrantAllFree = async (overrideTarget?: {
    telegramUserId: string;
    firstName?: string;
    lastName?: string | null;
    username?: string | null;
  }) => {
    if (!selectedGroupId || !user) return;
    const rawTarget = (overrideTarget?.telegramUserId ?? targetUserInput).trim();
    if (!rawTarget) {
      setError('Enter a Telegram User ID / @username or pick a member from the directory first.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{
        ok: boolean;
        snapshot: FreeGroupSnapshot;
      }>(`/api/free-manager/groups/${selectedGroupId}/grant`, {
        method: 'POST',
        token,
        requireAuth: true,
        body: {
          telegramUserId: rawTarget,
          firstName: overrideTarget?.firstName ?? (targetNameInput.trim() || undefined),
          lastName: overrideTarget?.lastName ?? undefined,
          username: overrideTarget?.username ?? undefined,
          note: noteInput.trim() || undefined,
        },
      });
      setSnapshot(res.snapshot);
      setGroupsList((prev) =>
        prev.map((g) =>
          g.id === selectedGroupId ? { ...g, activeFreeCount: res.snapshot.activeFreeCount } : g
        )
      );
      setNotice(`Granted unified ALL FREE permission to ${rawTarget} in ${res.snapshot.group.title}.`);
      setNoteInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to grant ALL FREE permission.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevokeAllFree = async (telegramUserId: string, label?: string) => {
    if (!selectedGroupId || !user) return;
    setRevokingId(telegramUserId);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{
        ok: boolean;
        revoked: boolean;
        snapshot: FreeGroupSnapshot;
      }>(`/api/free-manager/groups/${selectedGroupId}/revoke`, {
        method: 'POST',
        token,
        requireAuth: true,
        body: {
          telegramUserId,
          reason: noteInput.trim() || undefined,
        },
      });
      setSnapshot(res.snapshot);
      setGroupsList((prev) =>
        prev.map((g) =>
          g.id === selectedGroupId ? { ...g, activeFreeCount: res.snapshot.activeFreeCount } : g
        )
      );
      setNotice(
        res.revoked
          ? `Removed ALL FREE permission from ${label || telegramUserId}. Standard moderation rules now apply.`
          : `Member ${label || telegramUserId} did not have ALL FREE active.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove ALL FREE permission.');
    } finally {
      setRevokingId(null);
    }
  };

  if (!authLoading && !user) {
    return (
      <div className="mx-auto max-w-3xl py-8">
        <div className="glass-panel rounded-3xl p-8 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-400/35 bg-gradient-to-br from-amber-500/20 to-amber-700/10 text-amber-300 shadow-lg">
            <Lock className="h-7 w-7" />
          </div>
          <p className="font-mono text-[11px] font-bold tracking-[0.22em] text-amber-400 uppercase">
            GROUP ADMIN &amp; OWNER SECURITY
          </p>
          <h1 className="mt-2 font-display text-2xl font-bold text-white sm:text-3xl">
            ALL FREE Management Console
          </h1>
          <p className="mx-auto mt-3 max-w-lg text-sm leading-relaxed text-zinc-300">
            Sign in with your verified account to manage per-group ALL FREE moderation exemptions.
            Only verified Telegram group administrators and authorized group owners can grant, revoke,
            or inspect ALL FREE permissions.
          </p>
          <div className="mt-6 flex justify-center">
            <button
              type="button"
              onClick={onNavigateAuth}
              className="glass-btn-primary inline-flex items-center gap-2 rounded-xl px-6 py-3 text-sm font-bold whitespace-nowrap shrink-0 active:translate-y-[1px]"
            >
              <ShieldCheck className="h-4 w-4" />
              Sign In to Manage Groups
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* SECTION 1: ALL FREE OVERVIEW CARD */}
      <section className="glass-panel relative overflow-hidden rounded-3xl p-6 sm:p-7">
        <div className="pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full bg-amber-500/10 blur-3xl" />
        <div className="relative flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 space-y-2">
            <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
              KRISH GROUP RANKING PRO · SINGLE-TOGGLE PERMISSION ENGINE
            </p>
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-amber-400/40 bg-gradient-to-br from-amber-400/25 via-amber-500/15 to-transparent text-amber-300 shadow-[0_0_24px_rgba(212,175,55,0.28)]">
                <Crown className="h-5 w-5" />
              </div>
              <h1 className="ultra-gradient-text font-display text-2xl font-bold tracking-tight sm:text-3xl">
                ALL FREE Management Dashboard
              </h1>
            </div>
            <p className="max-w-3xl text-xs leading-relaxed text-zinc-300 sm:text-sm">
              Grant or revoke the unified <strong className="text-amber-300">ALL FREE</strong> moderation
              permission for specific members inside each Telegram group. Exempts permitted members from
              group message blocks (anti-link, content locks &amp; flood deletion) while keeping{' '}
              <strong className="text-zinc-100">Ranking, XP, Roles &amp; Admin Privileges</strong>{' '}
              strictly standard.
            </p>
            <p className="font-mono text-[11px] text-zinc-400">
              Telegram Admin Commands: <span className="text-amber-300">/free</span> ·{' '}
              <span className="text-amber-300">/unfree</span> ·{' '}
              <span className="text-amber-300">/freelist</span> (Admins Only)
            </p>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center lg:shrink-0">
            <select
              aria-label="Select Telegram group"
              value={selectedGroupId ?? ''}
              onChange={(e) => {
                const nextId = Number(e.target.value);
                setSelectedGroupId(Number.isInteger(nextId) && nextId > 0 ? nextId : null);
                setTargetUserInput('');
                setTargetNameInput('');
                setSelectedMemberPreview(null);
                setNotice(null);
                setError(null);
              }}
              disabled={groupsLoading || groupsList.length === 0}
              className="glass-input min-w-[230px] rounded-xl px-3.5 py-2.5 text-xs font-semibold"
            >
              {groupsList.length === 0 ? (
                <option value="">No authorized groups found</option>
              ) : (
                groupsList.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title} ({g.activeFreeCount} ALL FREE)
                  </option>
                ))
              )}
            </select>

            <button
              type="button"
              onClick={() => {
                loadAuthorizedGroups();
                if (selectedGroupId) loadGroupSnapshot(selectedGroupId, searchQuery);
              }}
              disabled={groupsLoading || snapshotLoading}
              className="glass-btn-secondary inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold whitespace-nowrap shrink-0 active:translate-y-[1px]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-amber-400 ${
                  groupsLoading || snapshotLoading ? 'animate-spin' : ''
                }`}
              />
              Refresh
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-rose-500/40 bg-rose-950/50 px-4 py-3 text-xs text-rose-200">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-400/40 bg-amber-950/35 px-4 py-3 text-xs text-amber-200">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <span>{notice}</span>
        </div>
      )}

      {!groupsLoading && groupsList.length === 0 ? (
        <div className="glass-panel rounded-3xl p-8 text-center">
          <Users className="mx-auto mb-3 h-9 w-9 text-amber-400/80" />
          <h2 className="font-display text-lg font-bold text-white">
            No Authorized Groups Available
          </h2>
          <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-zinc-400">
            Only verified Telegram group administrators, group owners, or platform administrators can
            manage ALL FREE permissions. Add the bot to your Telegram group (automatic activation) or
            link your Telegram account in Settings.
          </p>
          <div className="mt-5 flex justify-center">
            <button
              type="button"
              onClick={onNavigateGroups}
              className="glass-btn-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-bold whitespace-nowrap shrink-0 active:translate-y-[1px]"
            >
              Go to My Groups
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* SECTIONS 2, 3, 4 & 9: METRIC & IDENTITY 3D CARDS */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {/* Section 2: Active FREE member count */}
            <div className="glass-card-3d rounded-2xl p-5">
              <div className="flex items-center justify-between">
                <p className="font-mono text-[11px] font-bold tracking-wider text-zinc-400 uppercase">
                  Active FREE Members
                </p>
                <Crown className="h-4.5 w-4.5 text-amber-400" />
              </div>
              <p className="mt-2 font-display text-3xl font-bold text-amber-300 tabular-nums">
                {snapshot ? snapshot.activeFreeCount.toLocaleString() : '—'}
              </p>
              <p className="mt-1.5 text-[11px] text-zinc-400">
                Single unified ALL FREE toggle · Scoped strictly to selected group
              </p>
            </div>

            {/* Section 4: Group name and group ID */}
            <div className="glass-card-3d rounded-2xl p-5">
              <div className="flex items-center justify-between">
                <p className="font-mono text-[11px] font-bold tracking-wider text-zinc-400 uppercase">
                  Group Name &amp; ID
                </p>
                <Users className="h-4.5 w-4.5 text-amber-400" />
              </div>
              <p className="mt-2 truncate font-display text-lg font-bold text-white">
                {snapshot ? snapshot.group.title : 'Loading group...'}
              </p>
              <p className="mt-1 font-mono text-[11px] text-zinc-400 tabular-nums">
                Group #{snapshot?.group.id ?? '—'} · TG:{' '}
                <span className="text-amber-300">{snapshot?.group.telegramChatId ?? '—'}</span>
              </p>
            </div>

            {/* Section 3: Member name and Telegram ID */}
            <div className="glass-card-3d rounded-2xl p-5">
              <div className="flex items-center justify-between">
                <p className="font-mono text-[11px] font-bold tracking-wider text-zinc-400 uppercase">
                  Selected Member &amp; ID
                </p>
                <UserCheck className="h-4.5 w-4.5 text-amber-400" />
              </div>
              <p className="mt-2 truncate font-display text-lg font-bold text-white">
                {activeTargetPreview ? activeTargetPreview.name : 'No member selected'}
              </p>
              <p className="mt-1 truncate font-mono text-[11px] text-zinc-400 tabular-nums">
                {activeTargetPreview
                  ? `TG ID: ${activeTargetPreview.telegramUserId}${
                      activeTargetPreview.username ? ` · @${activeTargetPreview.username}` : ''
                    }`
                  : 'Select a member below or enter an ID'}
              </p>
            </div>

            {/* Section 9: FREE permission status */}
            <div className="glass-card-3d rounded-2xl p-5">
              <div className="flex items-center justify-between">
                <p className="font-mono text-[11px] font-bold tracking-wider text-zinc-400 uppercase">
                  FREE Permission Status
                </p>
                {activeTargetPreview?.isAllFree ? (
                  <ShieldCheck className="h-4.5 w-4.5 text-emerald-400" />
                ) : (
                  <ShieldOff className="h-4.5 w-4.5 text-zinc-400" />
                )}
              </div>
              <p
                className={`mt-2 font-display text-lg font-bold ${
                  activeTargetPreview?.isAllFree ? 'text-emerald-400' : 'text-zinc-200'
                }`}
              >
                {activeTargetPreview
                  ? activeTargetPreview.isAllFree
                    ? 'ALL FREE Active'
                    : 'Standard Member'
                  : 'Awaiting Selection'}
              </p>
              <p className="mt-1 text-[11px] text-zinc-400">
                {activeTargetPreview?.isAllFree
                  ? 'Moderation exempt · Ranking & roles remain standard'
                  : 'Standard anti-link, lock & flood rules apply'}
              </p>
            </div>
          </div>

          {/* SECTIONS 5, 6 & 8: GRANT / REMOVE ALL FREE ACTIONS + SEARCH MEMBERS */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Sections 5 & 6: Grant ALL FREE & Remove ALL FREE Action Console */}
            <section className="glass-panel rounded-2xl p-5 lg:col-span-5">
              <div className="border-b border-amber-400/15 pb-3.5">
                <h2 className="font-display text-base font-bold text-white">
                  Grant or Remove ALL FREE
                </h2>
                <p className="mt-1 text-xs text-zinc-400">
                  Single ALL FREE permission per member. Does not affect XP ranking, roles, or
                  admin privileges.
                </p>
              </div>

              <div className="mt-4 space-y-3.5">
                <div>
                  <label className="mb-1.5 block font-mono text-[11px] font-semibold text-zinc-300 uppercase">
                    Telegram User ID or @username
                  </label>
                  <input
                    type="text"
                    value={targetUserInput}
                    onChange={(e) => setTargetUserInput(e.target.value)}
                    placeholder="e.g. 5123456789 or @username"
                    className="glass-input w-full rounded-xl px-3.5 py-2.5 font-mono text-xs tabular-nums"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block font-mono text-[11px] font-semibold text-zinc-300 uppercase">
                    Member Display Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={targetNameInput}
                    onChange={(e) => setTargetNameInput(e.target.value)}
                    placeholder="Auto-resolved from Telegram or group records"
                    className="glass-input w-full rounded-xl px-3.5 py-2.5 text-xs"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block font-mono text-[11px] font-semibold text-zinc-300 uppercase">
                    Audit Note / Reason (Optional)
                  </label>
                  <input
                    type="text"
                    value={noteInput}
                    onChange={(e) => setNoteInput(e.target.value)}
                    placeholder="e.g. Verified community partner"
                    className="glass-input w-full rounded-xl px-3.5 py-2.5 text-xs"
                  />
                </div>

                <div className="grid grid-cols-1 gap-2.5 pt-2 sm:grid-cols-2">
                  {/* Section 5: Grant ALL FREE action */}
                  <button
                    type="button"
                    disabled={submitting || !selectedGroupId || !targetUserInput.trim()}
                    onClick={() => handleGrantAllFree()}
                    className="glass-btn-primary inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold whitespace-nowrap shrink-0 active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <UserPlus className="h-4 w-4" />
                    {submitting ? 'Granting...' : 'Grant ALL FREE'}
                  </button>

                  {/* Section 6: Remove ALL FREE action */}
                  <button
                    type="button"
                    disabled={
                      revokingId !== null ||
                      !selectedGroupId ||
                      !/^\d{3,20}$/.test(activeTargetPreview?.telegramUserId || targetUserInput.trim()) ||
                      !activeTargetPreview?.isAllFree
                    }
                    onClick={() => {
                      const uid = activeTargetPreview?.telegramUserId || targetUserInput.trim();
                      handleRevokeAllFree(uid, activeTargetPreview?.name);
                    }}
                    className="glass-btn-secondary inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold whitespace-nowrap shrink-0 active:translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <UserMinus className="h-4 w-4 text-rose-400" />
                    Remove ALL FREE
                  </button>
                </div>
              </div>
            </section>

            {/* Section 8: Search Members & Directory Picker */}
            <section className="glass-panel rounded-2xl p-5 lg:col-span-7">
              <div className="flex flex-col gap-3 border-b border-amber-400/15 pb-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="font-display text-base font-bold text-white">
                    Search Members Directory
                  </h2>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    Search observed group members by name, @username, or Telegram ID.
                  </p>
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-amber-400/80" />
                  <input
                    type="text"
                    aria-label="Search members"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search name, @user, or ID..."
                    className="glass-input w-full rounded-xl py-2 pr-8 pl-9 text-xs"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setSearchQuery('')}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 text-zinc-400 hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-3 max-h-[300px] overflow-y-auto pr-1">
                {snapshotLoading && !snapshot ? (
                  <div className="space-y-2 py-2">
                    {[1, 2, 3, 4].map((row) => (
                      <div
                        key={row}
                        className="h-11 animate-pulse rounded-xl border border-amber-400/10 bg-zinc-900/60"
                      />
                    ))}
                  </div>
                ) : !snapshot || snapshot.searchableMembers.length === 0 ? (
                  <div className="py-10 text-center text-xs text-zinc-400">
                    {searchQuery.trim()
                      ? `No observed members matched "${searchQuery.trim()}". You can still grant ALL FREE directly using their numeric Telegram ID on the left.`
                      : 'No observed group members recorded yet. Members appear automatically as they chat in the Telegram group, or enter a numeric Telegram ID directly.'}
                  </div>
                ) : (
                  <div className="divide-y divide-amber-400/10">
                    {snapshot.searchableMembers.map((member) => {
                      const fullName =
                        [member.firstName, member.lastName].filter(Boolean).join(' ').trim() ||
                        'Member';
                      const isSelected = targetUserInput.trim() === member.telegramUserId;
                      return (
                        <div
                          key={member.telegramUserId}
                          onClick={() => handleSelectMember(member)}
                          className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-amber-500/10 ${
                            isSelected ? 'bg-amber-500/15' : ''
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-white">
                              {fullName}
                              {member.username && (
                                <span className="ml-1.5 font-mono text-[11px] font-normal text-amber-300/90">
                                  @{member.username}
                                </span>
                              )}
                            </p>
                            <p className="mt-0.5 font-mono text-[11px] text-zinc-400 tabular-nums">
                              ID: {member.telegramUserId} · {member.messageCount.toLocaleString()}{' '}
                              msgs ·{' '}
                              <span
                                className={
                                  member.isAllFree
                                    ? 'font-semibold text-emerald-400'
                                    : 'text-zinc-400'
                                }
                              >
                                {member.permissionStatus}
                              </span>
                            </p>
                          </div>

                          <div className="shrink-0">
                            {member.isAllFree ? (
                              <button
                                type="button"
                                disabled={revokingId === member.telegramUserId}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleRevokeAllFree(member.telegramUserId, fullName);
                                }}
                                className="glass-btn-secondary rounded-lg px-3 py-1.5 text-[11px] font-semibold whitespace-nowrap shrink-0 active:translate-y-[1px]"
                              >
                                {revokingId === member.telegramUserId ? 'Removing...' : 'Remove'}
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSelectMember(member);
                                  handleGrantAllFree({
                                    telegramUserId: member.telegramUserId,
                                    firstName: member.firstName,
                                    lastName: member.lastName,
                                    username: member.username,
                                  });
                                }}
                                className="glass-btn-primary rounded-lg px-3 py-1.5 text-[11px] font-bold whitespace-nowrap shrink-0 active:translate-y-[1px]"
                              >
                                Grant ALL FREE
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* SECTION 7: ACTIVE FREE MEMBERS TABLE */}
          <section className="glass-panel rounded-2xl p-5">
            <div className="mb-4 flex flex-col gap-2 border-b border-amber-400/15 pb-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-display text-base font-bold text-white">
                  Active ALL FREE Members ({snapshot?.activeFreeMembers.length ?? 0})
                </h2>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Members below have unified ALL FREE active in{' '}
                  <span className="font-semibold text-amber-300">
                    {snapshot?.group.title || 'this group'}
                  </span>
                  .
                </p>
              </div>
              <p className="font-mono text-[11px] text-zinc-400 tabular-nums">
                Command Parity: /freelist
              </p>
            </div>

            {snapshotLoading && !snapshot ? (
              <div className="space-y-2">
                {[1, 2, 3].map((idx) => (
                  <div
                    key={idx}
                    className="h-11 animate-pulse rounded-xl border border-amber-400/10 bg-zinc-900/60"
                  />
                ))}
              </div>
            ) : !snapshot || snapshot.activeFreeMembers.length === 0 ? (
              <div className="rounded-xl border border-amber-400/15 bg-black/35 px-4 py-8 text-center">
                <Crown className="mx-auto mb-2.5 h-6 w-6 text-amber-400/60" />
                <p className="text-xs font-semibold text-zinc-200">
                  {searchQuery.trim()
                    ? `No active ALL FREE members match "${searchQuery.trim()}".`
                    : 'No members currently have ALL FREE enabled in this group.'}
                </p>
                <p className="mt-1 text-[11px] text-zinc-400">
                  Select a member above or use /free inside your Telegram group to grant ALL FREE.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-amber-400/20 font-mono text-[11px] text-zinc-400 uppercase">
                      <th className="py-2.5 pr-4">Member Name</th>
                      <th className="px-3 py-2.5">Telegram ID</th>
                      <th className="px-3 py-2.5">Permission Status</th>
                      <th className="px-3 py-2.5">Granted By</th>
                      <th className="px-3 py-2.5">Updated</th>
                      <th className="py-2.5 pl-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-amber-400/10">
                    {snapshot.activeFreeMembers.map((member) => (
                      <tr key={member.id} className="transition-colors hover:bg-amber-500/5">
                        <td className="py-3 pr-4">
                          <p className="font-semibold text-white">{member.fullName}</p>
                          <p className="font-mono text-[11px] text-zinc-400">
                            {member.username ? `@${member.username}` : 'No @username'}
                            {member.note ? ` · ${member.note}` : ''}
                          </p>
                        </td>
                        <td className="px-3 py-3 font-mono text-amber-300 tabular-nums">
                          {member.telegramUserId}
                        </td>
                        <td className="px-3 py-3">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-400">
                            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                            {member.permissionStatus}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-zinc-300">{member.grantedByName}</td>
                        <td className="px-3 py-3 font-mono text-[11px] text-zinc-400 tabular-nums">
                          {new Date(member.updatedAt).toLocaleString()}
                        </td>
                        <td className="py-3 pl-3 text-right">
                          <button
                            type="button"
                            disabled={revokingId === member.telegramUserId}
                            onClick={() =>
                              handleRevokeAllFree(member.telegramUserId, member.fullName)
                            }
                            className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-semibold text-rose-300 whitespace-nowrap shrink-0 active:translate-y-[1px]"
                          >
                            <UserMinus className="h-3.5 w-3.5" />
                            {revokingId === member.telegramUserId
                              ? 'Removing...'
                              : 'Remove ALL FREE'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* SECTION 10: RECENT GRANT / REVOKE ACTIVITY LOG */}
          <section className="glass-panel rounded-2xl p-5">
            <div className="mb-4 flex items-center justify-between border-b border-amber-400/15 pb-3.5">
              <div className="flex items-center gap-2">
                <History className="h-4.5 w-4.5 text-amber-400" />
                <div>
                  <h2 className="font-display text-base font-bold text-white">
                    Recent Grant &amp; Revoke Activity Log
                  </h2>
                  <p className="text-xs text-zinc-400">
                    Immutable PostgreSQL audit trail across Telegram commands and Dashboard actions.
                  </p>
                </div>
              </div>
              <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                {snapshot?.activityLogs.length ?? 0} entries
              </span>
            </div>

            {!snapshot || snapshot.activityLogs.length === 0 ? (
              <p className="py-6 text-center text-xs text-zinc-400">
                No ALL FREE grant or revoke actions logged yet for this group.
              </p>
            ) : (
              <div className="divide-y divide-amber-400/10">
                {snapshot.activityLogs.map((log) => (
                  <div
                    key={log.id}
                    className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-xs text-zinc-200">
                        <span
                          className={`font-mono font-bold uppercase ${
                            log.action === 'grant' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {log.action === 'grant' ? 'GRANTED' : 'REVOKED'}
                        </span>{' '}
                        <span className="font-semibold text-white">{log.targetName}</span>{' '}
                        <span className="font-mono text-[11px] text-amber-300 tabular-nums">
                          ({log.telegramUserId})
                        </span>
                        {log.targetUsername && (
                          <span className="ml-1 font-mono text-[11px] text-zinc-400">
                            @{log.targetUsername}
                          </span>
                        )}
                      </p>
                      <p className="mt-0.5 text-[11px] text-zinc-400">
                        By <span className="text-zinc-200">{log.actorName}</span> · Source:{' '}
                        <span className="font-mono text-amber-300 uppercase">{log.source}</span>
                        {log.reason ? ` · ${log.reason}` : ''}
                      </p>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-zinc-400 tabular-nums">
                      {new Date(log.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
};
