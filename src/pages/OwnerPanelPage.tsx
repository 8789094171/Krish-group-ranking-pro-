import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Crown,
  Database,
  LogIn,
  RefreshCw,
  Shield,
  Sparkles,
  Star,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { RouteKey } from '../components/Layout';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type { EcosystemControlsPayload, SeasonRecord } from '../types/api';

interface OwnerPanelPageProps {
  onNavigateAuth: () => void;
  onNavigate: (route: RouteKey) => void;
}

export const OwnerPanelPage: React.FC<OwnerPanelPageProps> = ({
  onNavigateAuth,
  onNavigate,
}) => {
  const { user, profile, getIdToken } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [overview, setOverview] = useState<{
    maintenanceMode?: { enabled: boolean; message: string };
    counts?: Record<string, number>;
  } | null>(null);
  const [starsTotal, setStarsTotal] = useState(0);
  const [ecoStatus, setEcoStatus] = useState<{
    controls?: EcosystemControlsPayload;
    aiTelemetry?: { usedToday: number; totalCalls: number };
    activeSeason?: SeasonRecord | null;
  } | null>(null);
  const [maintEnabled, setMaintEnabled] = useState(false);
  const [maintMessage, setMaintMessage] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadOwnerData = useCallback(async () => {
    if (!user || profile?.role !== 'admin') return;
    try {
      const token = await getIdToken();
      const [ov, stars, eco, seas] = await Promise.all([
        apiRequest<{
          maintenanceMode: { enabled: boolean; message: string };
          counts: Record<string, number>;
        }>('/api/admin/overview', { token }),
        apiRequest<{ totalStarsConfirmed: number }>('/api/stars/summary', { token }),
        apiRequest<{
          ok: boolean;
          controls: EcosystemControlsPayload;
          aiTelemetry?: { usedToday: number; totalCalls: number };
        }>('/api/admin/ecosystem-controls', { token }).catch(() => null),
        apiRequest<{ ok: boolean; seasons: SeasonRecord[] }>('/api/admin/seasons', { token }).catch(() => null),
      ]);
      setOverview(ov);
      setMaintEnabled(Boolean(ov.maintenanceMode?.enabled));
      setMaintMessage(ov.maintenanceMode?.message || '');
      setStarsTotal(stars.totalStarsConfirmed || 0);
      if (eco || seas) {
        const list = seas?.seasons || [];
        setEcoStatus({
          controls: eco?.controls,
          aiTelemetry: eco?.aiTelemetry,
          activeSeason: list.find((s) => s.status === 'active') || list[0] || null,
        });
      }
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to load owner diagnostics.',
      });
    }
  }, [user, profile, getIdToken]);

  useEffect(() => {
    loadOwnerData();
  }, [loadOwnerData]);

  if (!user) {
    return (
      <div className="glass-panel mx-auto max-w-md rounded-3xl p-8 text-center">
        <Crown className="mx-auto h-10 w-10 text-amber-400" />
        <h1 className="mt-3 font-display text-lg font-bold text-white">Owner Sign In Required</h1>
        <p className="mt-1 text-xs text-zinc-400">
          Authenticate with an authorized Owner / Super-Admin account to manage global settings.
        </p>
        <button
          type="button"
          onClick={onNavigateAuth}
          className="glass-btn-primary mt-4 inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold"
        >
          <LogIn className="h-3.5 w-3.5" /> Sign In
        </button>
      </div>
    );
  }

  if (profile?.role !== 'admin') {
    return (
      <div className="glass-panel mx-auto max-w-md rounded-3xl border border-rose-500/40 p-8 text-center">
        <Shield className="mx-auto h-10 w-10 text-rose-400" />
        <h1 className="mt-3 font-display text-lg font-bold text-white">Owner Access Restricted</h1>
        <p className="mt-1 text-xs text-zinc-400">
          Only authorized platform owners and administrators may access the Owner Panel.
        </p>
      </div>
    );
  }

  const runAction = async (key: string, fn: (token: string | null) => Promise<string>) => {
    setBusy(key);
    setNotice(null);
    try {
      const token = await getIdToken();
      const msg = await fn(token);
      setNotice({ type: 'success', text: msg });
      await loadOwnerData();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Owner command failed.',
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      <section className="glass-panel rounded-3xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
              KRISH GROUP RANKING PRO · OWNER COMMAND DECK
            </p>
            <h1 className="ultra-gradient-text mt-1 font-display text-2xl font-bold tracking-tight sm:text-3xl">
              Owner Panel &amp; Global Controls
            </h1>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-zinc-400">
              High-privilege owner console for maintenance control, Telegram command menu sync, Stars ledger audit, and security navigation.
            </p>
          </div>
          <button
            type="button"
            onClick={loadOwnerData}
            className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
          >
            <RefreshCw className="h-3.5 w-3.5 text-amber-300" />
            Refresh
          </button>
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

      {/* Owner Summary KPIs */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="neon-card-gold rounded-2xl p-5">
          <p className="text-xs text-zinc-400">Verified Groups</p>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
            {(overview?.counts?.groups ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="neon-card-purple rounded-2xl p-5">
          <p className="text-xs text-zinc-400">Registered Users</p>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
            {(overview?.counts?.users ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="neon-card-blue rounded-2xl p-5">
          <p className="text-xs text-zinc-400">Connected Bots</p>
          <p className="mt-2 font-display text-2xl font-bold text-white tabular-nums">
            {(overview?.counts?.bots ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="glass-card-3d rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Confirmed Stars</span>
            <Star className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-amber-300 tabular-nums">
            {starsTotal.toLocaleString()} ⭐
          </p>
        </div>
      </section>

      {/* Owner Quick Actions + Maintenance Control */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="glass-panel rounded-3xl p-6 space-y-4">
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-white">
            <Wrench className="h-4 w-4 text-amber-400" />
            Global Maintenance Mode
          </h2>
          <label className="inline-flex items-center gap-2 text-xs text-zinc-200">
            <input
              type="checkbox"
              checked={maintEnabled}
              onChange={(e) => setMaintEnabled(e.target.checked)}
              className="h-4 w-4 accent-amber-400"
            />
            Enable Read-Only Maintenance Mode
          </label>
          <input
            type="text"
            value={maintMessage}
            onChange={(e) => setMaintMessage(e.target.value)}
            placeholder="Custom maintenance banner message..."
            className="glass-input w-full rounded-xl px-3.5 py-2.5 text-xs"
          />
          <button
            type="button"
            disabled={busy === 'maint'}
            onClick={() =>
              runAction('maint', async (token) => {
                await apiRequest('/api/admin/system/maintenance', {
                  method: 'PUT',
                  token,
                  body: { enabled: maintEnabled, message: maintMessage },
                });
                return maintEnabled
                  ? 'Maintenance mode enabled across dashboard.'
                  : 'Maintenance mode disabled.';
              })
            }
            className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-bold disabled:opacity-50"
          >
            {busy === 'maint' ? 'Updating…' : 'Apply Maintenance Setting'}
          </button>
        </section>

        <section className="glass-panel rounded-3xl p-6 space-y-3">
          <h2 className="flex items-center gap-2 font-display text-base font-bold text-white">
            <Terminal className="h-4 w-4 text-purple-400" />
            Owner Console Shortcuts
          </h2>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              disabled={busy === 'sync'}
              onClick={() =>
                runAction('sync', async (token) => {
                  const res = await apiRequest<{ message?: string }>('/api/admin/telegram/sync-commands', {
                    method: 'POST',
                    token,
                  });
                  return res.message || 'Telegram Bot command menus synced.';
                })
              }
              className="glass-btn-neon-purple rounded-xl px-3.5 py-2.5 text-xs font-semibold text-left"
            >
              Sync Telegram Command Menus
            </button>
            <button
              type="button"
              onClick={() => onNavigate('admin')}
              className="glass-btn-secondary flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs font-semibold"
            >
              <Shield className="h-3.5 w-3.5 text-amber-400" />
              Open Full Admin Panel
            </button>
            <button
              type="button"
              onClick={() => onNavigate('all-free')}
              className="glass-btn-secondary flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs font-semibold"
            >
              <Crown className="h-3.5 w-3.5 text-amber-300" />
              ALL FREE Permissions
            </button>
            <button
              type="button"
              onClick={() => onNavigate('auto-delete')}
              className="glass-btn-secondary flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs font-semibold"
            >
              <Trash2 className="h-3.5 w-3.5 text-sky-400" />
              Auto-Delete &amp; Media Audit
            </button>
            <button
              type="button"
              onClick={() => onNavigate('donations')}
              className="glass-btn-secondary flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs font-semibold"
            >
              <Star className="h-3.5 w-3.5 text-amber-400" />
              Telegram Stars Ledger
            </button>
            <button
              type="button"
              onClick={() => onNavigate('database-health')}
              className="glass-btn-secondary flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs font-semibold"
            >
              <Database className="h-3.5 w-3.5 text-sky-400" />
              Database Health
            </button>
          </div>
        </section>
      </div>

      {/* Live Ecosystem Pro Status */}
      {ecoStatus && (
        <section className="glass-panel rounded-3xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-display text-base font-bold text-white">
              <Sparkles className="h-4 w-4 text-amber-400" />
              Ecosystem Pro, AI Quota &amp; Active Season Status
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('admin')}
              className="text-xs font-semibold text-amber-300 hover:underline"
            >
              Configure in Admin Console →
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 text-xs tabular-nums">
            <div className="rounded-2xl border border-white/10 bg-[#0b0b14] p-4">
              <p className="text-zinc-400">Active Competitive Season</p>
              <p className="mt-1 font-display text-base font-bold text-white">
                {ecoStatus.activeSeason
                  ? `S${ecoStatus.activeSeason.seasonNumber}: ${ecoStatus.activeSeason.title}`
                  : 'No Active Season'}
              </p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-[#0b0b14] p-4">
              <p className="text-zinc-400">AI Insights Quota Today</p>
              <p className="mt-1 font-display text-base font-bold text-amber-300">
                {ecoStatus.aiTelemetry?.usedToday ?? 0} / {ecoStatus.controls?.ai.dailyLimit ?? 100} calls
              </p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-[#0b0b14] p-4">
              <p className="text-zinc-400">Active Ecosystem Modules</p>
              <p className="mt-1 font-display text-base font-bold text-emerald-300">
                {ecoStatus.controls
                  ? `${Object.values(ecoStatus.controls.features).filter(Boolean).length} / ${
                      Object.values(ecoStatus.controls.features).length
                    } Enabled`
                  : '—'}
              </p>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
