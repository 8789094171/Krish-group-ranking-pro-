import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  CloudUpload,
  Database,
  RefreshCw,
  Shield,
  Terminal,
  Users,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import {
  listFirestoreVerifiedGroups,
  syncVerifiedGroupsToFirestore,
  type VerifiedGroupSyncInput,
} from '../lib/firestore-groups';
import { AddToGroupCard, OFFICIAL_BOT_USERNAME } from './AddToGroupCard';

interface GrowthOverviewPayload {
  ok: boolean;
  botUsername: string;
  liveVerifiedBotUsername: string | null;
  inviteUrl: string;
  verifiedCounts: {
    totalRecordedGroups: number;
    totalVerifiedGroups: number;
    adminGroups: number;
    memberGroups: number;
    removedOrInactiveGroups: number;
    totalVerifiedMembers: number;
  };
  recentAdditions: Array<{
    id: number;
    title: string;
    username: string | null;
    chatType: string;
    memberCount: number;
    botStatus: string;
    rank: number | null;
    addedAt: string;
    lastSyncedAt: string | null;
  }>;
  recentMembershipEvents: Array<{
    id: number;
    action: string;
    title: string;
    oldStatus: string | null;
    newStatus: string | null;
    memberCount: number | null;
    createdAt: string;
  }>;
  webhookHealth: {
    botConnected: boolean;
    webhookConnected: boolean;
    pendingUpdateCount: number;
    lastWebhookError: string | null;
    reason: string;
  };
}

interface AdminGrowthStatsPayload {
  ok: boolean;
  groups: VerifiedGroupSyncInput[];
  membershipEventTotals: Record<string, number>;
}

interface GrowthCenterSectionProps {
  onSelectGroup?: (groupId: number) => void;
}

function formatEventDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatMembershipAction(action: string): {
  label: string;
  tone: string;
} {
  switch (action) {
    case 'telegram_group_added':
    case 'group_auto_registered':
    case 'group_registered':
      return { label: 'Added & Verified', tone: 'text-emerald-300' };
    case 'telegram_group_removed':
      return { label: 'Bot Removed', tone: 'text-rose-300' };
    case 'telegram_group_status_changed':
      return { label: 'Status Updated', tone: 'text-amber-300' };
    default:
      return { label: action, tone: 'text-slate-300' };
  }
}

export const GrowthCenterSection: React.FC<GrowthCenterSectionProps> = ({ onSelectGroup }) => {
  const { user, profile, getIdToken } = useAuth();
  const [overview, setOverview] = useState<GrowthOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [firestoreCount, setFirestoreCount] = useState<number | null>(null);
  const [firestoreStatusNote, setFirestoreStatusNote] = useState<string | null>(null);
  const [syncingFirestore, setSyncingFirestore] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const loadOverview = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);

    try {
      const data = await apiRequest<GrowthOverviewPayload>('/api/growth/overview');
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Growth Center data.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const loadFirestoreCount = useCallback(async () => {
    if (!user) {
      setFirestoreCount(null);
      setFirestoreStatusNote('Sign in to view mirrored Firebase Firestore verified group records.');
      return;
    }
    try {
      const docs = await listFirestoreVerifiedGroups();
      setFirestoreCount(docs.length);
      setFirestoreStatusNote(null);
    } catch (err) {
      setFirestoreCount(null);
      setFirestoreStatusNote(
        err instanceof Error
          ? 'Firestore read requires a verified signed-in session permitted by firestore.rules.'
          : 'Unable to query Firestore verified_groups.'
      );
    }
  }, [user]);

  useEffect(() => {
    loadOverview(false);
  }, [loadOverview]);

  useEffect(() => {
    loadFirestoreCount();
  }, [loadFirestoreCount]);

  const handleSyncToFirestore = async () => {
    setSyncingFirestore(true);
    setSyncMessage(null);
    setSyncError(null);

    try {
      const token = await getIdToken();
      if (!token) {
        throw new Error('Sign in with an administrator account to sync verified groups.');
      }
      const adminData = await apiRequest<AdminGrowthStatsPayload>('/api/growth/admin-stats', {
        token,
      });
      const result = await syncVerifiedGroupsToFirestore(adminData.groups);
      setSyncMessage(
        `Synced ${result.syncedCount} verified group record(s) to Firestore (${result.createdCount} created, ${result.updatedCount} updated).`
      );
      await loadFirestoreCount();
    } catch (err) {
      setSyncError(
        err instanceof Error ? err.message : 'Failed to sync verified groups to Firestore.'
      );
    } finally {
      setSyncingFirestore(false);
    }
  };

  const counts = overview?.verifiedCounts;
  const webhook = overview?.webhookHealth;
  const isAdmin = profile?.role === 'admin';

  return (
    <div className="space-y-6">
      {/* Section Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] font-semibold tracking-[0.2em] text-amber-400 uppercase">
            GROWTH CENTER · VERIFIED TELEGRAM MEMBERSHIP
          </p>
          <h2 className="mt-1 font-display text-2xl font-bold tracking-tight text-white">
            Add-to-Group &amp; Verified Group Growth
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Real Telegram group membership tracking powered by live <code className="text-violet-300">my_chat_member</code> updates, Cloud SQL PostgreSQL, and Firebase Firestore.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            loadOverview(true);
            loadFirestoreCount();
          }}
          disabled={refreshing}
          className="inline-flex items-center gap-2 rounded-xl border border-amber-400/30 bg-[#0D1021] px-4 py-2 text-xs font-semibold text-amber-200 transition hover:border-amber-400/60 hover:text-white disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh Verified Stats
        </button>
      </div>

      {/* Primary Add-to-Group Card */}
      <AddToGroupCard />

      {/* Loading / Error State */}
      {loading && !overview ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-28 animate-pulse rounded-2xl border border-white/10 bg-[#0D1021]"
            />
          ))}
        </div>
      ) : error && !overview ? (
        <div className="rounded-2xl border border-rose-500/35 bg-[#080912] p-5 text-xs text-rose-200">
          <div className="flex items-center gap-2 font-semibold text-rose-300">
            <AlertCircle className="h-4 w-4" />
            Unable to load verified Growth Center stats
          </div>
          <p className="mt-1 text-rose-200/80">{error}</p>
        </div>
      ) : (
        <>
          {/* 4 Verified KPI Cards (Strict Real Data Only) */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-amber-400/20 bg-[#080912] p-5">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                <span>Total Verified Groups</span>
                <Users className="h-4 w-4 text-amber-400" />
              </div>
              <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
                {(counts?.totalVerifiedGroups ?? 0).toLocaleString()}
              </p>
              <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
                {(counts?.totalRecordedGroups ?? 0).toLocaleString()} total recorded in DB
              </p>
            </div>

            <div className="rounded-2xl border border-violet-400/20 bg-[#080912] p-5">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                <span>Admin-Permitted Groups</span>
                <Shield className="h-4 w-4 text-violet-400" />
              </div>
              <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
                {(counts?.adminGroups ?? 0).toLocaleString()}
              </p>
              <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
                {(counts?.memberGroups ?? 0).toLocaleString()} standard member groups
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-[#080912] p-5">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                <span>Verified Group Members</span>
                <Activity className="h-4 w-4 text-emerald-400" />
              </div>
              <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
                {(counts?.totalVerifiedMembers ?? 0).toLocaleString()}
              </p>
              <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
                {(counts?.removedOrInactiveGroups ?? 0).toLocaleString()} removed / inactive
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-[#080912] p-5">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
                <span>Telegram Webhook Health</span>
                {webhook?.webhookConnected ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                ) : (
                  <XCircle className="h-4 w-4 text-amber-400" />
                )}
              </div>
              <p className="mt-2 font-mono text-base font-bold text-white uppercase">
                {webhook?.botConnected
                  ? webhook.webhookConnected
                    ? 'WEBHOOK ACTIVE'
                    : 'BOT READY · POLLING'
                  : 'BOT OFFLINE'}
              </p>
              <p className="mt-1 truncate font-mono text-[11px] text-slate-400">
                {overview?.liveVerifiedBotUsername
                  ? `@${overview.liveVerifiedBotUsername}`
                  : `@${OFFICIAL_BOT_USERNAME}`}{' '}
                · {webhook?.pendingUpdateCount ?? 0} pending
              </p>
            </div>
          </div>

          {/* Two-Column Detail Grid: Recent Verified Additions + Real Membership Events */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Recent Group Additions (7 cols) */}
            <div className="rounded-3xl border border-white/10 bg-[#080912] p-6 lg:col-span-7">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-base font-bold text-white">
                    Recent Verified Group Additions
                  </h3>
                  <p className="text-xs text-slate-400">
                    Groups confirmed live by the Telegram Bot API with zero duplicate chat IDs.
                  </p>
                </div>
                <span className="font-mono text-[11px] font-semibold text-amber-300 tabular-nums">
                  {overview?.recentAdditions.length ?? 0} shown
                </span>
              </div>

              {!overview || overview.recentAdditions.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/15 bg-[#0D1021]/60 p-8 text-center">
                  <p className="text-sm font-semibold text-white">
                    No verified groups confirmed yet
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Use the Add to Group button above to invite @{OFFICIAL_BOT_USERNAME} to your
                    Telegram group. Once Telegram sends a verified membership event, it will appear
                    here automatically.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-white/10 font-mono text-[11px] text-slate-400 uppercase">
                        <th className="py-2.5 pr-3">Group</th>
                        <th className="py-2.5 pr-3">Status</th>
                        <th className="py-2.5 pr-3 text-right">Members</th>
                        <th className="py-2.5 text-right">Added</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/8">
                      {overview.recentAdditions.map((g) => (
                        <tr
                          key={g.id}
                          onClick={() => onSelectGroup?.(g.id)}
                          className={`transition ${
                            onSelectGroup ? 'cursor-pointer hover:bg-white/[0.04]' : ''
                          }`}
                        >
                          <td className="py-3 pr-3">
                            <p className="font-semibold text-white">{g.title}</p>
                            <p className="font-mono text-[11px] text-slate-400">
                              {g.username ? `@${g.username}` : g.chatType}
                              {g.rank ? ` · Rank #${g.rank}` : ''}
                            </p>
                          </td>
                          <td className="py-3 pr-3">
                            <span
                              className={`font-mono text-[11px] font-semibold uppercase ${
                                g.botStatus === 'administrator' || g.botStatus === 'creator'
                                  ? 'text-amber-300'
                                  : 'text-violet-300'
                              }`}
                            >
                              {g.botStatus}
                            </span>
                          </td>
                          <td className="py-3 pr-3 text-right font-mono text-slate-200 tabular-nums">
                            {g.memberCount.toLocaleString()}
                          </td>
                          <td className="py-3 text-right font-mono text-[11px] text-slate-400 tabular-nums">
                            {formatEventDate(g.addedAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Real Membership Events Feed (5 cols) */}
            <div className="rounded-3xl border border-white/10 bg-[#080912] p-6 lg:col-span-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-base font-bold text-white">
                    Live Membership Events
                  </h3>
                  <p className="text-xs text-slate-400">
                    Recorded from real Telegram <code className="text-violet-300">my_chat_member</code> updates.
                  </p>
                </div>
              </div>

              {!overview || overview.recentMembershipEvents.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/15 bg-[#0D1021]/60 p-6 text-center text-xs text-slate-400">
                  No membership transitions recorded yet. Adding, promoting, or removing the bot in
                  any Telegram group logs a verified event here.
                </div>
              ) : (
                <div className="divide-y divide-white/8">
                  {overview.recentMembershipEvents.slice(0, 8).map((ev) => {
                    const meta = formatMembershipAction(ev.action);
                    return (
                      <div key={ev.id} className="py-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className={`font-mono text-[11px] font-bold uppercase ${meta.tone}`}>
                            {meta.label}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                            {formatEventDate(ev.createdAt)}
                          </span>
                        </div>
                        <p className="mt-1 truncate font-semibold text-white">{ev.title}</p>
                        <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                          {ev.oldStatus && ev.newStatus
                            ? `${ev.oldStatus} → ${ev.newStatus}`
                            : ev.newStatus
                              ? `status: ${ev.newStatus}`
                              : 'verified event'}
                          {typeof ev.memberCount === 'number'
                            ? ` · ${ev.memberCount.toLocaleString()} members`
                            : ''}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Bot Commands & Firebase Firestore Mirror Row */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Telegram Bot Invitation Commands */}
            <div className="rounded-3xl border border-white/10 bg-[#080912] p-6 lg:col-span-7">
              <div className="mb-3 flex items-center gap-2">
                <Terminal className="h-4 w-4 text-amber-400" />
                <h3 className="font-display text-base font-bold text-white">
                  Telegram Bot Add-to-Group Commands
                </h3>
              </div>
              <p className="text-xs text-slate-400">
                All existing commands remain preserved. New invitation and growth analytics commands
                are ready in private chats and groups:
              </p>
              <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {[
                  {
                    cmd: '/invite',
                    desc: 'Displays the official invitation link and inline Add to Group button.',
                  },
                  {
                    cmd: '/growthstats',
                    desc: 'Admin-only real verified group growth & membership event report.',
                  },
                  {
                    cmd: '/start & /help',
                    desc: 'Preserved welcome & command guides with inline Add to Group button.',
                  },
                  {
                    cmd: '/groups · /groupstats',
                    desc: 'Live active group listing and analytics (groups auto-activate when the bot is added).',
                  },
                ].map((item) => (
                  <div
                    key={item.cmd}
                    className="rounded-xl border border-white/8 bg-[#0D1021]/80 p-3.5"
                  >
                    <code className="font-mono text-xs font-bold text-amber-300">{item.cmd}</code>
                    <p className="mt-1 text-xs leading-relaxed text-slate-400">{item.desc}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* Firebase Firestore Verified Groups Sync */}
            <div className="rounded-3xl border border-violet-400/20 bg-[#080912] p-6 lg:col-span-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Database className="h-4 w-4 text-violet-400" />
                  <h3 className="font-display text-base font-bold text-white">
                    Firebase Firestore Mirror
                  </h3>
                </div>
                {firestoreCount !== null && (
                  <span className="font-mono text-xs font-bold text-amber-300 tabular-nums">
                    {firestoreCount.toLocaleString()} synced
                  </span>
                )}
              </div>

              <p className="text-xs leading-relaxed text-slate-400">
                Verified Telegram groups are persisted immediately in Cloud SQL PostgreSQL upon
                webhook receipt and can be mirrored to the hardened Firestore{' '}
                <code className="text-violet-300">verified_groups</code> collection with
                deterministic <code className="text-violet-300">tg_&lt;chatId&gt;</code> document
                IDs to prevent duplicates.
              </p>

              {firestoreStatusNote && (
                <p className="mt-3 rounded-xl border border-white/10 bg-[#0D1021] px-3 py-2 text-[11px] text-slate-300">
                  {firestoreStatusNote}
                </p>
              )}

              {syncMessage && (
                <p className="mt-3 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                  {syncMessage}
                </p>
              )}

              {syncError && (
                <p className="mt-3 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  {syncError}
                </p>
              )}

              <div className="mt-4">
                {isAdmin ? (
                  <button
                    type="button"
                    onClick={handleSyncToFirestore}
                    disabled={syncingFirestore}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-violet-400/45 bg-violet-600/25 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-violet-600/40 disabled:opacity-50"
                  >
                    <CloudUpload className="h-4 w-4 text-amber-300" />
                    {syncingFirestore
                      ? 'Syncing Verified Groups…'
                      : 'Sync Verified Groups to Firestore'}
                  </button>
                ) : (
                  <p className="font-mono text-[11px] text-slate-400">
                    Admin sign-in required to push verified PostgreSQL groups into Firestore.
                  </p>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
