import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  HardDrive,
  LogIn,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface AutoDeleteRuleRow {
  groupId: number;
  groupTitle: string;
  telegramChatId: string;
  enabled: boolean;
  delaySeconds: number;
  deleteBotReplies: boolean;
  deleteCommandTriggers: boolean;
  deleteMediaMessages: boolean;
  pendingCount: number;
}

interface MediaAuditPayload {
  musicBytes: number;
  videoBytes: number;
  broadcastBytes: number;
  totalTrackCount: number;
  totalVideoCount: number;
  pendingAutoDeleteCount: number;
}

interface AutoDeleteMediaPageProps {
  onNavigateAuth: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const AutoDeleteMediaPage: React.FC<AutoDeleteMediaPageProps> = ({ onNavigateAuth }) => {
  const { user, getIdToken } = useAuth();
  const [rules, setRules] = useState<AutoDeleteRuleRow[]>([]);
  const [audit, setAudit] = useState<MediaAuditPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const token = user ? await getIdToken() : null;
      const [rulesRes, auditRes] = await Promise.all([
        apiRequest<{ rules: AutoDeleteRuleRow[] }>('/api/auto-delete/rules', { token }),
        apiRequest<MediaAuditPayload>('/api/auto-delete/media-audit', { token }),
      ]);
      setRules(rulesRes.rules || []);
      setAudit(auditRes);
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to load Auto-Delete rules.',
      });
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const updateRuleLocal = (groupId: number, patch: Partial<AutoDeleteRuleRow>) => {
    setRules((prev) => prev.map((r) => (r.groupId === groupId ? { ...r, ...patch } : r)));
  };

  const handleSaveRule = async (rule: AutoDeleteRuleRow) => {
    if (!user) {
      onNavigateAuth();
      return;
    }
    setBusyKey(`save-${rule.groupId}`);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/auto-delete/rules/${rule.groupId}`, {
        method: 'PUT',
        token,
        body: {
          enabled: rule.enabled,
          delaySeconds: rule.delaySeconds,
          deleteBotReplies: rule.deleteBotReplies,
          deleteCommandTriggers: rule.deleteCommandTriggers,
          deleteMediaMessages: rule.deleteMediaMessages,
        },
      });
      setNotice({ type: 'success', text: `Saved Auto-Delete rule for ${rule.groupTitle}.` });
      await loadData();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save Auto-Delete rule.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunCleanup = async () => {
    if (!user) {
      onNavigateAuth();
      return;
    }
    setBusyKey('cleanup');
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ processed: number; deleted: number }>(
        '/api/auto-delete/run-cleanup',
        { method: 'POST', token }
      );
      setNotice({
        type: 'success',
        text: `Cleanup ran: ${res.deleted} due messages deleted out of ${res.processed} checked.`,
      });
      await loadData();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Cleanup execution failed.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-6">
      <section className="glass-panel rounded-3xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-sky-400 uppercase">
              KRISH GROUP RANKING PRO · AUTO-DELETE &amp; MEDIA ENGINE
            </p>
            <h1 className="ultra-gradient-text mt-1 font-display text-2xl font-bold tracking-tight sm:text-3xl">
              Auto-Delete Worker &amp; Media Storage Tools
            </h1>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-zinc-400">
              Configure per-group timed auto-deletion (<code className="text-sky-300">/autodelete</code> &amp;{' '}
              <code className="text-sky-300">/cleanup</code>) and inspect live stored Music, Video, and Broadcast media footprint.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={loadData}
              disabled={loading}
              className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-sky-400' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleRunCleanup}
              disabled={busyKey === 'cleanup'}
              className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {busyKey === 'cleanup' ? 'Running…' : 'Run Due Cleanup Now'}
            </button>
          </div>
        </div>
      </section>

      {notice && (
        <div
          className={`flex items-center gap-2 rounded-2xl border px-4 py-3 text-xs ${
            notice.type === 'success'
              ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
              : 'border-rose-400/35 bg-rose-500/15 text-rose-200'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Real Storage Audit KPIs */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="neon-card-purple rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Music Audio Storage</span>
            <HardDrive className="h-4 w-4 text-purple-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
            {formatBytes(audit?.musicBytes ?? 0)}
          </p>
          <p className="mt-1 font-mono text-[11px] text-zinc-400">
            {audit?.totalTrackCount ?? 0} tracks tracked
          </p>
        </div>

        <div className="neon-card-blue rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Video Center Storage</span>
            <HardDrive className="h-4 w-4 text-sky-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
            {formatBytes(audit?.videoBytes ?? 0)}
          </p>
          <p className="mt-1 font-mono text-[11px] text-zinc-400">
            {audit?.totalVideoCount ?? 0} videos tracked
          </p>
        </div>

        <div className="neon-card-gold rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Broadcast Media Cache</span>
            <HardDrive className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
            {formatBytes(audit?.broadcastBytes ?? 0)}
          </p>
          <p className="mt-1 font-mono text-[11px] text-zinc-400">Verified disk media</p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Pending Auto-Deletions</span>
            <Clock className="h-4 w-4 text-amber-300" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
            {(audit?.pendingAutoDeleteCount ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-zinc-400">Queued in worker</p>
        </div>
      </section>

      {/* Per-Group Auto-Delete Rules */}
      <section className="glass-panel rounded-3xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-bold text-white">
              Group Auto-Delete Policies ({rules.length})
            </h2>
            <p className="text-xs text-zinc-400">
              Bot requires Telegram &ldquo;Delete messages&rdquo; admin permission in the group to execute deletions.
            </p>
          </div>
          {!user && (
            <button
              type="button"
              onClick={onNavigateAuth}
              className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In to Edit
            </button>
          )}
        </div>

        {rules.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-white/15 p-8 text-center text-xs text-zinc-400">
            No active Telegram groups connected yet.
          </p>
        ) : (
          <div className="space-y-3">
            {rules.map((r) => (
              <div
                key={r.groupId}
                className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-black/45 p-4 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="min-w-0">
                  <p className="truncate font-display text-sm font-bold text-white">
                    {r.groupTitle}
                  </p>
                  <p className="font-mono text-[11px] text-zinc-400">
                    Chat {r.telegramChatId} · {r.pendingCount} pending queued
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <label className="inline-flex items-center gap-1.5 text-zinc-200">
                    <input
                      type="checkbox"
                      checked={r.enabled}
                      onChange={(e) => updateRuleLocal(r.groupId, { enabled: e.target.checked })}
                      className="h-4 w-4 accent-amber-400"
                    />
                    Enabled
                  </label>

                  <select
                    value={r.delaySeconds}
                    onChange={(e) =>
                      updateRuleLocal(r.groupId, { delaySeconds: Number(e.target.value) })
                    }
                    className="glass-input rounded-lg px-2.5 py-1.5 text-xs"
                  >
                    <option value={15}>15 sec</option>
                    <option value={30}>30 sec</option>
                    <option value={60}>1 min</option>
                    <option value={300}>5 min</option>
                    <option value={1800}>30 min</option>
                    <option value={3600}>1 hour</option>
                    <option value={86400}>24 hours</option>
                  </select>

                  <label className="inline-flex items-center gap-1.5 text-zinc-300">
                    <input
                      type="checkbox"
                      checked={r.deleteBotReplies}
                      onChange={(e) =>
                        updateRuleLocal(r.groupId, { deleteBotReplies: e.target.checked })
                      }
                      className="h-4 w-4 accent-purple-400"
                    />
                    Bot Replies
                  </label>

                  <label className="inline-flex items-center gap-1.5 text-zinc-300">
                    <input
                      type="checkbox"
                      checked={r.deleteCommandTriggers}
                      onChange={(e) =>
                        updateRuleLocal(r.groupId, { deleteCommandTriggers: e.target.checked })
                      }
                      className="h-4 w-4 accent-sky-400"
                    />
                    /Commands
                  </label>

                  <label className="inline-flex items-center gap-1.5 text-zinc-300">
                    <input
                      type="checkbox"
                      checked={r.deleteMediaMessages}
                      onChange={(e) =>
                        updateRuleLocal(r.groupId, { deleteMediaMessages: e.target.checked })
                      }
                      className="h-4 w-4 accent-amber-400"
                    />
                    Media
                  </label>

                  <button
                    type="button"
                    disabled={busyKey === `save-${r.groupId}`}
                    onClick={() => handleSaveRule(r)}
                    className="glass-btn-neon-blue inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {busyKey === `save-${r.groupId}` ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
