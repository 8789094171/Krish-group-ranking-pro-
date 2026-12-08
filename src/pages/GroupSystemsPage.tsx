import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlarmClock,
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Download,
  Flag,
  Globe,
  Hash,
  KeyRound,
  Languages,
  Palette,
  QrCode,
  RefreshCw,
  ScrollText,
  Settings,
  ShieldAlert,
  Terminal,
  Trash2,
  UserCheck,
  Wrench,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface GroupSummary {
  id: number;
  telegramChatId: string;
  title: string;
  username: string | null;
  memberCount: number;
}

interface GroupSystemsOverview {
  ok: boolean;
  groups: GroupSummary[];
  selectedGroup: GroupSummary | null;
  settings: {
    welcomeEnabled: boolean;
    welcomeMessage: string;
    goodbyeEnabled: boolean;
    goodbyeMessage: string;
    rulesText: string;
    rankingEnabled: boolean;
    gamesEnabled: boolean;
    moderationLogEnabled: boolean;
    locks?: Record<string, boolean> | null;
  } | null;
  securityConfig: {
    language: string;
    theme: string;
  } | null;
  events: Array<{
    id: number;
    eventType: string;
    actorName: string;
    summary: string;
    createdAt: string;
  }>;
  reports: Array<{
    id: number;
    reason: string;
    details: string;
    status: string;
    resolutionNote: string | null;
    reporterEmail: string | null;
    createdAt: string;
  }>;
  reminders: Array<{
    id: number;
    messageText: string;
    creatorName: string;
    runAt: string;
    status: string;
  }>;
  commandActivityLogs: Array<{
    id: number;
    command: string;
    category: string;
    username: string | null;
    telegramUserId: string | null;
    status: string;
    source: string;
    createdAt: string;
  }>;
  topCommands: Array<{ command: string; count: number }>;
}

type SystemTab =
  | 'welcome_rules'
  | 'events_reports'
  | 'commands_config'
  | 'reminders'
  | 'qr_translate'
  | 'utilities';

export function GroupSystemsPage({ onNavigateAuth }: { onNavigateAuth: () => void }) {
  const { user, getIdToken } = useAuth();
  const [tab, setTab] = useState<SystemTab>('welcome_rules');
  const [groupId, setGroupId] = useState<number | null>(null);
  const [data, setData] = useState<GroupSystemsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Welcome/Goodbye/Rules/Config Form
  const [welcomeEnabled, setWelcomeEnabled] = useState(false);
  const [welcomeMessage, setWelcomeMessage] = useState('');
  const [goodbyeEnabled, setGoodbyeEnabled] = useState(false);
  const [goodbyeMessage, setGoodbyeMessage] = useState('');
  const [welcomeCard, setWelcomeCard] = useState(false);
  const [rulesText, setRulesText] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [language, setLanguage] = useState('en');
  const [savingConfig, setSavingConfig] = useState(false);

  // Reminder form
  const [remDelay, setRemDelay] = useState(30);
  const [remMsg, setRemMsg] = useState('');
  const [creatingRem, setCreatingRem] = useState(false);

  // QR generator
  const [qrText, setQrText] = useState('https://t.me/');
  const [qrTheme, setQrTheme] = useState<'gold' | 'purple' | 'dark' | 'classic'>('gold');
  const [qrOutput, setQrOutput] = useState<{ pngDataUrl: string; svg: string } | null>(null);
  const [qrBusy, setQrBusy] = useState(false);

  // Translation tool
  const [trText, setTrText] = useState('');
  const [trLang, setTrLang] = useState('hi');
  const [trResult, setTrResult] = useState<{ translated: string; detectedSourceLang: string | null } | null>(null);
  const [trBusy, setTrBusy] = useState(false);

  // Utility tool
  const [utilAction, setUtilAction] = useState<'base64_encode' | 'base64_decode' | 'hash' | 'passgen' | 'colorhex' | 'calc'>('passgen');
  const [utilInput, setUtilInput] = useState('KRISH GROUP RANKING PRO');
  const [utilAlgo, setUtilAlgo] = useState<'sha256' | 'sha512' | 'md5'>('sha256');
  const [utilLen, setUtilLen] = useState(20);
  const [utilOut, setUtilOut] = useState<string>('');
  const [utilColorHex, setUtilColorHex] = useState<string | null>(null);

  const loadOverview = useCallback(async (targetGroupId?: number | null) => {
    setLoading(true);
    setError(null);
    try {
      const q = targetGroupId ? `?groupId=${targetGroupId}` : '';
      const res = await fetch(`/api/group-systems/overview${q}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Unable to load group systems.');
      const ov = body as GroupSystemsOverview;
      setData(ov);
      if (ov.selectedGroup) {
        setGroupId(ov.selectedGroup.id);
        if (ov.selectedGroup.username && qrText === 'https://t.me/') {
          setQrText(`https://t.me/${ov.selectedGroup.username.replace(/^@/, '')}`);
        }
      }
      if (ov.settings) {
        setWelcomeEnabled(ov.settings.welcomeEnabled);
        setWelcomeMessage(ov.settings.welcomeMessage);
        setGoodbyeEnabled(ov.settings.goodbyeEnabled);
        setGoodbyeMessage(ov.settings.goodbyeMessage);
        setRulesText(ov.settings.rulesText);
        setWelcomeCard(Boolean(ov.settings.locks?.welcomeCard));
      }
      if (ov.securityConfig) {
        setTimezone(ov.securityConfig.theme || 'UTC');
        setLanguage(ov.securityConfig.language || 'en');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load group systems.');
    } finally {
      setLoading(false);
    }
  }, [qrText]);

  useEffect(() => {
    loadOverview(groupId);
  }, []);

  const handleSaveConfig = async () => {
    if (!groupId) return;
    if (!user) {
      onNavigateAuth();
      return;
    }
    setSavingConfig(true);
    setNotice(null);
    setError(null);
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/group-systems/config/${groupId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          welcomeEnabled,
          welcomeMessage,
          goodbyeEnabled,
          goodbyeMessage,
          welcomeCard,
          rulesText,
          timezone,
          language,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Save failed.');
      setNotice('Group settings, welcome/goodbye templates, rules, and timezone saved.');
      await loadOverview(groupId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleResolveReport = async (id: number, status: 'resolved' | 'dismissed') => {
    if (!user) {
      onNavigateAuth();
      return;
    }
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/group-systems/reports/${id}/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b?.error || 'Unable to update report.');
      }
      setNotice(`Report #${id} marked ${status}.`);
      loadOverview(groupId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    }
  };

  const handleCreateReminder = async () => {
    if (!groupId || !remMsg.trim()) return;
    if (!user) {
      onNavigateAuth();
      return;
    }
    setCreatingRem(true);
    setError(null);
    try {
      const token = await getIdToken();
      const res = await fetch('/api/group-systems/reminders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          groupId,
          delayMinutes: remDelay,
          messageText: remMsg.trim(),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Reminder creation failed.');
      setRemMsg('');
      setNotice('Reminder scheduled cleanly.');
      loadOverview(groupId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reminder failed.');
    } finally {
      setCreatingRem(false);
    }
  };

  const handleCancelReminder = async (id: number) => {
    if (!user) {
      onNavigateAuth();
      return;
    }
    try {
      const token = await getIdToken();
      await fetch(`/api/group-systems/reminders/${id}`, {
        method: 'DELETE',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      loadOverview(groupId);
    } catch {
      // ignore
    }
  };

  const handleGenerateQr = async () => {
    if (!qrText.trim()) return;
    setQrBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/group-systems/tools/qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: qrText.trim(), theme: qrTheme, size: 512 }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'QR generation failed.');
      setQrOutput({ pngDataUrl: body.pngDataUrl, svg: body.svg });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'QR error.');
    } finally {
      setQrBusy(false);
    }
  };

  const handleTranslate = async () => {
    if (!trText.trim()) return;
    setTrBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/group-systems/tools/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: trText.trim(), targetLang: trLang }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Translation failed.');
      setTrResult({ translated: body.translated, detectedSourceLang: body.detectedSourceLang });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Translation unavailable.');
    } finally {
      setTrBusy(false);
    }
  };

  const handleRunUtility = async () => {
    setError(null);
    setUtilColorHex(null);
    try {
      const res = await fetch('/api/group-systems/tools/utility', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: utilAction,
          input: utilInput,
          algorithm: utilAlgo,
          length: utilLen,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Utility error.');
      setUtilOut(body.result || '');
      if (body.color?.hex) setUtilColorHex(body.color.hex);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Utility failed.');
    }
  };

  const TABS: Array<{ id: SystemTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'welcome_rules', label: 'Welcome, Goodbye & Rules', icon: BookOpen },
    { id: 'events_reports', label: 'Event Logs & Mod Reports', icon: Flag },
    { id: 'commands_config', label: 'Command Logs & Config', icon: Terminal },
    { id: 'reminders', label: 'Reminder System', icon: AlarmClock },
    { id: 'qr_translate', label: 'QR Code & Translator', icon: QrCode },
    { id: 'utilities', label: 'Utility Tools', icon: Wrench },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="glass-panel rounded-3xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-300">
            KRISH GROUP RANKING PRO · 10 Group Systems
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white mt-1">
            Group Systems, Events, Reminders &amp; Utilities
          </h1>
          <p className="text-sm text-zinc-300 mt-1">
            Manage welcome/goodbye automation, rules, group event logs, moderation reports, command logs, reminders, QR codes, translation &amp; utilities.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {data?.groups && data.groups.length > 0 && (
            <select
              value={groupId ?? ''}
              onChange={(e) => {
                const next = Number(e.target.value);
                setGroupId(next);
                loadOverview(next);
              }}
              className="glass-input rounded-xl px-3.5 py-2.5 text-sm font-medium min-w-[200px]"
            >
              {data.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title} ({g.memberCount} members)
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => loadOverview(groupId)}
            disabled={loading}
            className="min-h-[42px] px-4 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-semibold text-white inline-flex items-center gap-2"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </section>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`min-h-[42px] px-4 py-2 rounded-2xl border text-xs font-bold inline-flex items-center gap-2 transition ${
                active
                  ? 'border-amber-400/70 bg-gradient-to-r from-amber-500/20 to-purple-500/20 text-amber-200'
                  : 'border-white/10 bg-[#0b0b13]/80 text-zinc-400 hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-sm text-rose-200 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/25 px-4 py-3 text-sm text-emerald-200 flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* TAB 1: Welcome, Goodbye & Rules Manager */}
      {tab === 'welcome_rules' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="glass-panel rounded-3xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <UserCheck className="w-5 h-5 text-amber-300" />
                Welcome &amp; Goodbye Manager
              </h2>
              <span className="text-xs font-mono text-zinc-400">/welcomeon · /goodbyeon</span>
            </div>

            <label className="flex items-center justify-between rounded-2xl border border-white/10 bg-[#0b0b13] p-3.5 cursor-pointer">
              <div>
                <p className="text-sm font-semibold text-white">Enable Welcome Messages</p>
                <p className="text-xs text-zinc-400">Greets new members using {'{user}'} and {'{group}'}</p>
              </div>
              <input
                type="checkbox"
                checked={welcomeEnabled}
                onChange={(e) => setWelcomeEnabled(e.target.checked)}
                className="h-5 w-5 accent-amber-400"
              />
            </label>

            <textarea
              rows={3}
              value={welcomeMessage}
              onChange={(e) => setWelcomeMessage(e.target.value)}
              placeholder="Welcome {user} to {group}!"
              className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
            />

            <label className="flex items-center justify-between rounded-2xl border border-white/10 bg-[#0b0b13] p-3.5 cursor-pointer">
              <div>
                <p className="text-sm font-semibold text-white">Enable Goodbye Messages</p>
                <p className="text-xs text-zinc-400">Logs departures and notifies group cleanly</p>
              </div>
              <input
                type="checkbox"
                checked={goodbyeEnabled}
                onChange={(e) => setGoodbyeEnabled(e.target.checked)}
                className="h-5 w-5 accent-purple-400"
              />
            </label>

            <textarea
              rows={2}
              value={goodbyeMessage}
              onChange={(e) => setGoodbyeMessage(e.target.value)}
              placeholder="{user} has left {group}."
              className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
            />

            <label className="flex items-center justify-between rounded-2xl border border-white/10 bg-[#0b0b13] p-3.5 cursor-pointer">
              <span className="text-sm font-semibold text-white">Branded Welcome Visual Card (/setwelcomeimg)</span>
              <input
                type="checkbox"
                checked={welcomeCard}
                onChange={(e) => setWelcomeCard(e.target.checked)}
                className="h-5 w-5 accent-amber-400"
              />
            </label>
          </div>

          <div className="glass-panel rounded-3xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <BookOpen className="w-5 h-5 text-purple-300" />
                Rules Manager
              </h2>
              <span className="text-xs font-mono text-zinc-400">/setrules · /rules · /acceptrules</span>
            </div>

            <textarea
              rows={7}
              value={rulesText}
              onChange={(e) => setRulesText(e.target.value)}
              placeholder="1. Be respectful&#10;2. No spam links&#10;3. Follow Telegram community rules"
              className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
            />

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <button
                type="button"
                onClick={() => setRulesText('')}
                className="min-h-[42px] px-4 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-semibold text-zinc-300"
              >
                Clear Rules Draft
              </button>
              <button
                type="button"
                disabled={savingConfig || !groupId}
                onClick={handleSaveConfig}
                className="min-h-[44px] px-6 rounded-xl bg-gradient-to-r from-amber-400 to-yellow-300 text-[#07070c] font-bold text-sm hover:brightness-105 disabled:opacity-50"
              >
                {savingConfig ? 'Saving...' : 'Save Welcome, Goodbye & Rules'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Group Event Logs & Moderation Reports */}
      {tab === 'events_reports' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="glass-panel rounded-3xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <ScrollText className="w-5 h-5 text-sky-400" />
                Group Event Logs ({data?.events.length ?? 0})
              </h2>
              <span className="text-xs font-mono text-zinc-400">/groupevents · /eventstats</span>
            </div>
            <div className="space-y-2 max-h-[440px] overflow-y-auto pr-1">
              {!data?.events.length ? (
                <p className="text-sm text-zinc-400 py-8 text-center">No group event logs recorded yet.</p>
              ) : (
                data.events.map((ev) => (
                  <div key={ev.id} className="rounded-2xl border border-white/10 bg-[#0b0b13] p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono uppercase text-amber-300">{ev.eventType}</span>
                      <span className="text-zinc-500 tabular-nums">{new Date(ev.createdAt).toLocaleString()}</span>
                    </div>
                    <p className="text-zinc-200 mt-1">
                      <span className="font-semibold text-purple-300">{ev.actorName}:</span> {ev.summary}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="glass-panel rounded-3xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-rose-400" />
                Moderation Reports ({data?.reports.length ?? 0})
              </h2>
              <span className="text-xs font-mono text-zinc-400">/modreport · /modreports</span>
            </div>
            <div className="space-y-2.5 max-h-[440px] overflow-y-auto pr-1">
              {!data?.reports.length ? (
                <p className="text-sm text-zinc-400 py-8 text-center">No moderation reports submitted for this group.</p>
              ) : (
                data.reports.map((rep) => (
                  <div key={rep.id} className="rounded-2xl border border-white/10 bg-[#0b0b13] p-3.5 text-xs space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-white">
                        Report #{rep.id} · <span className="text-amber-300 uppercase">{rep.status}</span>
                      </span>
                      <span className="text-zinc-500">{rep.reporterEmail || 'Member'}</span>
                    </div>
                    <p className="text-zinc-300">{rep.details}</p>
                    {rep.status === 'open' && (
                      <div className="flex gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleResolveReport(rep.id, 'resolved')}
                          className="px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 font-semibold hover:bg-emerald-500/30"
                        >
                          Resolve
                        </button>
                        <button
                          type="button"
                          onClick={() => handleResolveReport(rep.id, 'dismissed')}
                          className="px-3 py-1.5 rounded-lg bg-white/10 text-zinc-300 font-semibold hover:bg-white/15"
                        >
                          Dismiss
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Command Activity Logs & Group Config */}
      {tab === 'commands_config' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 glass-panel rounded-3xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <Activity className="w-5 h-5 text-purple-300" />
                Command Activity Logs
              </h2>
              <span className="text-xs font-mono text-zinc-400">/cmdlogs · /cmdstats</span>
            </div>
            {data?.topCommands && data.topCommands.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {data.topCommands.slice(0, 6).map((tc) => (
                  <span key={tc.command} className="rounded-xl border border-purple-400/30 bg-purple-500/10 px-3 py-1 text-xs font-mono text-purple-200 tabular-nums">
                    /{tc.command}: {tc.count}
                  </span>
                ))}
              </div>
            )}
            <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
              {!data?.commandActivityLogs.length ? (
                <p className="text-sm text-zinc-400 py-8 text-center">No command execution logs recorded yet.</p>
              ) : (
                data.commandActivityLogs.map((log) => (
                  <div key={log.id} className="rounded-xl border border-white/10 bg-[#0b0b13] px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <span className="font-mono font-bold text-amber-300">/{log.command}</span>
                      <span className="text-zinc-400 ml-2">
                        by {log.username ? `@${log.username}` : log.telegramUserId || 'member'} ({log.source})
                      </span>
                    </div>
                    <span className={`font-mono uppercase ${log.status === 'success' ? 'text-emerald-400' : log.status === 'blocked' ? 'text-rose-400' : 'text-amber-400'}`}>
                      {log.status}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="lg:col-span-5 glass-panel rounded-3xl p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
              <Settings className="w-5 h-5 text-amber-300" />
              Group Configuration
            </h2>
            <label className="block text-xs text-zinc-300">
              Display Timezone (IANA, e.g. Asia/Kolkata, UTC)
              <input
                type="text"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="glass-input mt-1 w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </label>
            <label className="block text-xs text-zinc-300">
              Default Language Code
              <input
                type="text"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="glass-input mt-1 w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </label>
            <button
              type="button"
              disabled={savingConfig || !groupId}
              onClick={handleSaveConfig}
              className="w-full min-h-[44px] rounded-xl bg-gradient-to-r from-purple-600 to-amber-500 text-white font-bold text-sm hover:brightness-110 disabled:opacity-50"
            >
              {savingConfig ? 'Saving...' : 'Update Group Configuration'}
            </button>
          </div>
        </div>
      )}

      {/* TAB 4: Reminder System */}
      {tab === 'reminders' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 glass-panel rounded-3xl p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
              <AlarmClock className="w-5 h-5 text-amber-300" />
              Schedule New Reminder
            </h2>
            <label className="block text-xs text-zinc-300">
              Delay (Minutes)
              <input
                type="number"
                min={1}
                max={43200}
                value={remDelay}
                onChange={(e) => setRemDelay(Math.max(1, Number(e.target.value) || 15))}
                className="glass-input mt-1 w-full rounded-xl px-3.5 py-2.5 text-sm tabular-nums"
              />
            </label>
            <label className="block text-xs text-zinc-300">
              Reminder Message
              <textarea
                rows={3}
                value={remMsg}
                onChange={(e) => setRemMsg(e.target.value)}
                placeholder="Announcement: Weekly Voice Chat Tournament starts soon!"
                className="glass-input mt-1 w-full rounded-xl px-3.5 py-2.5 text-sm"
              />
            </label>
            <button
              type="button"
              disabled={creatingRem || !remMsg.trim() || !groupId}
              onClick={handleCreateReminder}
              className="w-full min-h-[44px] rounded-xl bg-amber-400 text-[#07070c] font-bold text-sm hover:bg-amber-300 disabled:opacity-50"
            >
              {creatingRem ? 'Scheduling...' : 'Create Group Reminder'}
            </button>
          </div>

          <div className="lg:col-span-7 glass-panel rounded-3xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-white">Scheduled Reminders</h2>
              <span className="text-xs font-mono text-zinc-400">/remind · /delremind · /clearreminders</span>
            </div>
            <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
              {!data?.reminders.length ? (
                <p className="text-sm text-zinc-400 py-8 text-center">No reminders scheduled for this group.</p>
              ) : (
                data.reminders.map((r) => (
                  <div key={r.id} className="rounded-2xl border border-white/10 bg-[#0b0b13] p-3.5 flex items-center justify-between gap-3 text-xs">
                    <div>
                      <p className="font-semibold text-white">{r.messageText}</p>
                      <p className="text-zinc-400 mt-0.5 tabular-nums">
                        #{r.id} · Due {new Date(r.runAt).toLocaleString()} · <span className="uppercase text-amber-300">{r.status}</span>
                      </p>
                    </div>
                    {r.status === 'pending' && (
                      <button
                        type="button"
                        onClick={() => handleCancelReminder(r.id)}
                        className="p-2 rounded-lg text-zinc-400 hover:text-rose-400 hover:bg-rose-500/10"
                        title="Cancel reminder"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: QR Code Generator & Translation Tools */}
      {tab === 'qr_translate' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="glass-panel rounded-3xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <QrCode className="w-5 h-5 text-amber-300" />
                QR Code Generator
              </h2>
              <span className="text-xs font-mono text-zinc-400">/qrcode · /qrstyle · /qrgroup</span>
            </div>
            <input
              type="text"
              value={qrText}
              onChange={(e) => setQrText(e.target.value)}
              placeholder="Enter URL or invite text"
              className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
            <div className="grid grid-cols-4 gap-2">
              {(['gold', 'purple', 'dark', 'classic'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setQrTheme(t)}
                  className={`py-2 rounded-xl border text-xs font-bold capitalize ${
                    qrTheme === t ? 'border-amber-400 bg-amber-400/20 text-amber-200' : 'border-white/10 bg-[#0b0b13] text-zinc-300'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={qrBusy || !qrText.trim()}
              onClick={handleGenerateQr}
              className="w-full min-h-[44px] rounded-xl bg-gradient-to-r from-amber-400 to-yellow-300 text-[#07070c] font-bold text-sm"
            >
              {qrBusy ? 'Generating QR...' : 'Generate Styled QR PNG'}
            </button>
            {qrOutput && (
              <div className="rounded-2xl border border-amber-400/25 bg-[#07070d] p-4 flex flex-col items-center gap-3">
                <img src={qrOutput.pngDataUrl} alt="Generated QR Code" className="w-48 h-48 rounded-xl" />
                <a
                  href={qrOutput.pngDataUrl}
                  download={`krish_qr_${qrTheme}.png`}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-300 hover:underline"
                >
                  <Download className="w-3.5 h-3.5" /> Download High-Res PNG
                </a>
              </div>
            )}
          </div>

          <div className="glass-panel rounded-3xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <Languages className="w-5 h-5 text-purple-300" />
                Multi-Language Translator
              </h2>
              <span className="text-xs font-mono text-zinc-400">/trlang · /detectlang</span>
            </div>
            <textarea
              rows={4}
              value={trText}
              onChange={(e) => setTrText(e.target.value)}
              placeholder="Enter text in any language..."
              className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
            <div className="flex gap-3">
              <select
                value={trLang}
                onChange={(e) => setTrLang(e.target.value)}
                className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
              >
                <option value="en">English (en)</option>
                <option value="hi">Hindi (hi)</option>
                <option value="es">Spanish (es)</option>
                <option value="fr">French (fr)</option>
                <option value="de">German (de)</option>
                <option value="ar">Arabic (ar)</option>
                <option value="ja">Japanese (ja)</option>
                <option value="ko">Korean (ko)</option>
                <option value="ru">Russian (ru)</option>
                <option value="zh-CN">Chinese (zh-CN)</option>
              </select>
              <button
                type="button"
                disabled={trBusy || !trText.trim()}
                onClick={handleTranslate}
                className="flex-1 min-h-[44px] rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold text-sm"
              >
                {trBusy ? 'Translating...' : 'Translate Now'}
              </button>
            </div>
            {trResult && (
              <div className="rounded-2xl border border-purple-400/30 bg-purple-950/20 p-4 space-y-1 text-sm">
                <p className="text-xs font-mono text-purple-300">
                  Detected Source: {(trResult.detectedSourceLang || 'auto').toUpperCase()}
                </p>
                <p className="text-white">{trResult.translated}</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 6: Utility Tools */}
      {tab === 'utilities' && (
        <div className="glass-panel rounded-3xl p-6 space-y-5 max-w-3xl">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
              <Wrench className="w-5 h-5 text-sky-400" />
              Developer &amp; Member Utility Suite
            </h2>
            <span className="text-xs font-mono text-zinc-400">/base64 · /hash · /passgen · /colorhex · /calc</span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {(
              [
                ['passgen', 'Password Generator', KeyRound],
                ['hash', 'Cryptographic Hash', Hash],
                ['base64_encode', 'Base64 Encode', Globe],
                ['base64_decode', 'Base64 Decode', Globe],
                ['colorhex', 'HEX Color Inspector', Palette],
                ['calc', 'Safe Math Calc', Activity],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setUtilAction(id)}
                className={`min-h-[42px] px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                  utilAction === id ? 'border-amber-400 bg-amber-400/15 text-amber-200' : 'border-white/10 bg-[#0b0b13] text-zinc-300'
                }`}
              >
                <Icon className="w-4 h-4" />
                {label}
              </button>
            ))}
          </div>

          {utilAction !== 'passgen' && (
            <input
              type="text"
              value={utilInput}
              onChange={(e) => setUtilInput(e.target.value)}
              placeholder={utilAction === 'colorhex' ? '#F5C451' : utilAction === 'calc' ? 'sqrt(144) + 2^8' : 'Enter input text'}
              className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm font-mono"
            />
          )}

          {utilAction === 'hash' && (
            <select value={utilAlgo} onChange={(e) => setUtilAlgo(e.target.value as 'sha256' | 'sha512' | 'md5')} className="glass-input rounded-xl px-3.5 py-2 text-sm">
              <option value="sha256">SHA-256</option>
              <option value="sha512">SHA-512</option>
              <option value="md5">MD5</option>
            </select>
          )}

          {utilAction === 'passgen' && (
            <label className="block text-xs text-zinc-300">
              Password Length ({utilLen} characters)
              <input type="range" min={8} max={48} value={utilLen} onChange={(e) => setUtilLen(Number(e.target.value))} className="mt-2 w-full accent-amber-400" />
            </label>
          )}

          <button
            type="button"
            onClick={handleRunUtility}
            className="min-h-[44px] px-6 rounded-xl bg-gradient-to-r from-amber-400 to-purple-500 text-white font-bold text-sm"
          >
            Execute Utility
          </button>

          {utilOut && (
            <div className="rounded-2xl border border-white/15 bg-[#07070d] p-4 flex items-center gap-3">
              {utilColorHex && <span className="w-10 h-10 rounded-xl border border-white/20 shrink-0" style={{ backgroundColor: utilColorHex }} />}
              <code className="text-sm font-mono text-amber-300 break-all">{utilOut}</code>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
