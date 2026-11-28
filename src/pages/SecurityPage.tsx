import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Filter,
  Link2Off,
  LogIn,
  MessageSquareHeart,
  RefreshCw,
  Save,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Waves,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface GroupSecuritySettings {
  antiSpamEnabled: boolean;
  antiLinkEnabled: boolean;
  antiFloodEnabled: boolean;
  floodMaxMessages: number;
  floodWindowSeconds: number;
  deleteFloodMessages: boolean;
  welcomeEnabled: boolean;
  welcomeMessage: string;
  goodbyeEnabled: boolean;
  goodbyeMessage: string;
  moderationLogEnabled: boolean;
  rulesText: string;
}

interface SecurityGroupItem {
  groupId: number;
  title: string;
  username: string | null;
  telegramChatId: string;
  memberCount: number;
  botStatus: string;
  canDeleteMessages: boolean;
  canRestrictMembers: boolean;
  canPinMessages: boolean;
  settings: GroupSecuritySettings;
  activeWarnings: number;
  totalWarnings: number;
  keywordFilters: number;
}

interface SecurityOverviewResponse {
  summary: {
    managedGroups: number;
    antiSpamActive: number;
    antiLinkActive: number;
    antiFloodActive: number;
    welcomeActive: number;
    totalActiveWarnings: number;
    totalKeywordFilters: number;
  };
  groups: SecurityGroupItem[];
  recentSecurityLogs: Array<{
    id: number;
    action: string;
    targetType: string;
    targetId: string | null;
    status: string;
    actorEmail: string | null;
    createdAt: string;
  }>;
}

interface SecurityPageProps {
  onNavigateAuth: () => void;
  onSelectGroup: (groupId: number) => void;
}

export const SecurityPage: React.FC<SecurityPageProps> = ({ onNavigateAuth, onSelectGroup }) => {
  const { user, loading: authLoading, getIdToken } = useAuth();
  const [data, setData] = useState<SecurityOverviewResponse | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [draft, setDraft] = useState<GroupSecuritySettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadSecurity = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<SecurityOverviewResponse>('/api/security/overview', { token });
      setData(res);
      if (res.groups.length > 0) {
        setSelectedGroupId((prev) => {
          const found = res.groups.find((g) => g.groupId === prev);
          const next = found ?? res.groups[0];
          setDraft(next.settings);
          return next.groupId;
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load group security controls.');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    if (user) {
      loadSecurity();
    }
  }, [user, loadSecurity]);

  const selectedGroup = data?.groups.find((g) => g.groupId === selectedGroupId) ?? null;

  const handleSelectGroup = (g: SecurityGroupItem) => {
    setSelectedGroupId(g.groupId);
    setDraft({ ...g.settings });
    setNotice(null);
    setError(null);
  };

  const handleSave = async () => {
    if (!selectedGroup || !draft || !user) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/security/groups/${selectedGroup.groupId}`, {
        method: 'PATCH',
        token,
        body: draft,
      });
      setNotice(`Saved live protection rules for ${selectedGroup.title}.`);
      await loadSecurity();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save security rules.');
    } finally {
      setSaving(false);
    }
  };

  if (authLoading) {
    return <div className="glass-panel h-56 animate-pulse rounded-2xl" />;
  }

  if (!user) {
    return (
      <div className="glass-panel mx-auto max-w-xl rounded-2xl p-8 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-violet-400/35 bg-violet-500/15 text-violet-300">
          <LogIn className="h-6 w-6" />
        </div>
        <h1 className="mt-4 font-display text-xl font-bold text-white">
          Sign in to Manage Group Security
        </h1>
        <p className="mt-2 text-xs leading-relaxed text-slate-400">
          Configure real-time Anti-Link, Anti-Spam, Anti-Flood thresholds, Welcome &amp; Goodbye greetings, Warnings, and Moderation Logs for your connected Telegram groups.
        </p>
        <button
          type="button"
          onClick={onNavigateAuth}
          className="glass-btn-primary mt-6 rounded-xl px-5 py-2.5 text-xs font-semibold"
        >
          Sign In
        </button>
      </div>
    );
  }

  const summary = data?.summary;

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="glass-panel rounded-2xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] font-bold tracking-wider text-cyan-300 uppercase">
              AUTOMATED MODERATION &amp; SHIELD ENGINE
            </p>
            <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-white">
              Group Security Control Center
            </h1>
            <p className="mt-1 text-xs text-slate-400">
              Every toggle writes directly to PostgreSQL <code className="text-cyan-300">group_settings</code> and is enforced live by @cchatfightbot and active Clone Bots.
            </p>
          </div>
          <button
            type="button"
            onClick={loadSecurity}
            disabled={loading}
            className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Policies
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-xl border border-rose-400/35 bg-rose-500/12 px-4 py-3 text-xs text-rose-200">
            {error}
          </div>
        )}
        {notice && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/12 px-4 py-3 text-xs text-emerald-200">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            {notice}
          </div>
        )}
      </section>

      {/* Summary KPIs */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Anti-Spam Active</span>
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {summary?.antiSpamActive ?? 0}
            <span className="text-sm font-medium text-slate-400">
              {' '}
              / {summary?.managedGroups ?? 0}
            </span>
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400">Groups protected</p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Anti-Link &amp; Flood</span>
            <Link2Off className="h-4 w-4 text-cyan-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {summary?.antiLinkActive ?? 0}
            <span className="text-sm font-medium text-slate-400">
              {' '}
              / {summary?.antiFloodActive ?? 0}
            </span>
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400">Link block / Flood guard</p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Active Warnings</span>
            <AlertTriangle className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {summary?.totalActiveWarnings ?? 0}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400">Issued via /warn</p>
        </div>

        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-400">
            <span>Keyword Filters</span>
            <Filter className="h-4 w-4 text-violet-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {summary?.totalKeywordFilters ?? 0}
          </p>
          <p className="mt-1 font-mono text-[11px] text-slate-400">Configured via /filter</p>
        </div>
      </section>

      {/* Main Split Workspace */}
      {!data || data.groups.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center">
          <ShieldAlert className="mx-auto h-9 w-9 text-cyan-400" />
          <p className="mt-3 text-sm font-semibold text-white">No connected groups under your account</p>
          <p className="mt-1 text-xs text-slate-400">
            Add @cchatfightbot as an administrator in your Telegram group and connect it via Connect Telegram to unlock real-time moderation toggles.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Group Selector List */}
          <div className="glass-panel rounded-2xl p-4 lg:col-span-4">
            <p className="px-2 pb-3 font-mono text-[11px] font-bold tracking-wider text-slate-400 uppercase">
              Managed Groups ({data.groups.length})
            </p>
            <div className="space-y-2">
              {data.groups.map((g) => {
                const active = g.groupId === selectedGroupId;
                return (
                  <button
                    key={g.groupId}
                    type="button"
                    onClick={() => handleSelectGroup(g)}
                    className={`w-full rounded-xl border p-3.5 text-left transition ${
                      active
                        ? 'border-cyan-400/45 bg-gradient-to-r from-violet-600/25 via-blue-600/20 to-cyan-500/20'
                        : 'border-white/10 bg-white/[0.03] hover:border-white/20 hover:bg-white/[0.06]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-sm font-semibold text-white">{g.title}</p>
                      <span className="font-mono text-[10px] text-cyan-300 uppercase">
                        {g.botStatus}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
                      {g.memberCount.toLocaleString()} members · {g.activeWarnings} warns ·{' '}
                      {g.keywordFilters} filters
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Selected Group Policy Editor */}
          <div className="glass-panel rounded-2xl p-6 lg:col-span-8">
            {selectedGroup && draft && (
              <div className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
                  <div>
                    <h2 className="font-display text-lg font-bold text-white">
                      {selectedGroup.title}
                    </h2>
                    <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                      Delete Permission:{' '}
                      <span
                        className={
                          selectedGroup.canDeleteMessages ? 'text-emerald-400' : 'text-amber-400'
                        }
                      >
                        {selectedGroup.canDeleteMessages ? 'GRANTED' : 'MISSING'}
                      </span>{' '}
                      · Restrict Permission:{' '}
                      <span
                        className={
                          selectedGroup.canRestrictMembers ? 'text-emerald-400' : 'text-amber-400'
                        }
                      >
                        {selectedGroup.canRestrictMembers ? 'GRANTED' : 'MISSING'}
                      </span>
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectGroup(selectedGroup.groupId)}
                      className="glass-btn-secondary rounded-xl px-3 py-2 text-xs font-semibold"
                    >
                      Open Group Detail
                    </button>
                    <button
                      type="button"
                      onClick={handleSave}
                      disabled={saving}
                      className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {saving ? 'Saving…' : 'Save Protection Rules'}
                    </button>
                  </div>
                </div>

                {/* Protection Toggles Grid */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {[
                    {
                      key: 'antiSpamEnabled' as const,
                      label: 'Anti-Spam Filter',
                      desc: 'Enforces cooldowns and rejects burst spam from ranking & chat.',
                      icon: Shield,
                    },
                    {
                      key: 'antiLinkEnabled' as const,
                      label: 'Anti-Link Protection',
                      desc: 'Blocks unauthorized URLs and t.me invite links from non-admins.',
                      icon: Link2Off,
                    },
                    {
                      key: 'antiFloodEnabled' as const,
                      label: 'Anti-Flood Guard',
                      desc: 'Detects rapid message flooding above your configured threshold.',
                      icon: Waves,
                    },
                    {
                      key: 'deleteFloodMessages' as const,
                      label: 'Auto-Delete Flood Messages',
                      desc: 'Deletes excess messages when bot has Delete permission.',
                      icon: ShieldAlert,
                    },
                    {
                      key: 'welcomeEnabled' as const,
                      label: 'Welcome New Members',
                      desc: 'Automatically greets newly joined Telegram members.',
                      icon: MessageSquareHeart,
                    },
                    {
                      key: 'goodbyeEnabled' as const,
                      label: 'Goodbye Notices',
                      desc: 'Logs member departure greetings when enabled.',
                      icon: MessageSquareHeart,
                    },
                  ].map((item) => {
                    const Icon = item.icon;
                    const enabled = draft[item.key];
                    return (
                      <label
                        key={item.key}
                        className={`flex cursor-pointer items-start justify-between gap-3 rounded-xl border p-4 transition ${
                          enabled
                            ? 'border-cyan-400/40 bg-cyan-500/10'
                            : 'border-white/10 bg-white/[0.03] hover:border-white/20'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <Icon
                            className={`mt-0.5 h-4 w-4 shrink-0 ${
                              enabled ? 'text-cyan-300' : 'text-slate-400'
                            }`}
                          />
                          <div>
                            <p className="text-xs font-semibold text-white">{item.label}</p>
                            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
                              {item.desc}
                            </p>
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={enabled}
                          onChange={(e) =>
                            setDraft({ ...draft, [item.key]: e.target.checked })
                          }
                          className="mt-1 h-4 w-4 accent-cyan-400"
                        />
                      </label>
                    );
                  })}
                </div>

                {/* Flood Thresholds */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300">
                      Flood Max Messages (2–30)
                    </label>
                    <input
                      type="number"
                      min={2}
                      max={30}
                      value={draft.floodMaxMessages}
                      onChange={(e) =>
                        setDraft({ ...draft, floodMaxMessages: Number(e.target.value) || 6 })
                      }
                      className="glass-input mt-1.5 w-full rounded-xl px-3 py-2 text-xs tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300">
                      Flood Time Window (seconds)
                    </label>
                    <input
                      type="number"
                      min={3}
                      max={120}
                      value={draft.floodWindowSeconds}
                      onChange={(e) =>
                        setDraft({ ...draft, floodWindowSeconds: Number(e.target.value) || 10 })
                      }
                      className="glass-input mt-1.5 w-full rounded-xl px-3 py-2 text-xs tabular-nums"
                    />
                  </div>
                </div>

                {/* Welcome & Rules Templates */}
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300">
                      Welcome Message Template ({'{user}'}, {'{group}'})
                    </label>
                    <textarea
                      rows={2}
                      value={draft.welcomeMessage}
                      onChange={(e) => setDraft({ ...draft, welcomeMessage: e.target.value })}
                      className="glass-input mt-1.5 w-full rounded-xl px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300">
                      Group Rules (/rules response)
                    </label>
                    <textarea
                      rows={3}
                      value={draft.rulesText}
                      onChange={(e) => setDraft({ ...draft, rulesText: e.target.value })}
                      placeholder="1. Be respectful. 2. No spam or unauthorized links."
                      className="glass-input mt-1.5 w-full rounded-xl px-3 py-2 text-xs"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Recent Security Audit Logs */}
      {data && data.recentSecurityLogs.length > 0 && (
        <section className="glass-panel rounded-2xl p-6">
          <h2 className="font-display text-sm font-bold tracking-wider text-white uppercase">
            Recent Security &amp; Moderation Audit Trail
          </h2>
          <div className="mt-4 divide-y divide-white/8">
            {data.recentSecurityLogs.slice(0, 8).map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-mono font-semibold text-cyan-300">{log.action}</span>
                  <span className="mx-2 text-slate-500">·</span>
                  <span className="text-slate-300">
                    {log.targetType}
                    {log.targetId ? ` #${log.targetId}` : ''}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {new Date(log.createdAt).toISOString().replace('T', ' ').slice(0, 19)} UTC
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
