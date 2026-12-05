import React from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { IntegrationStatus, MaintenanceModeState } from '../types/api';

interface IntegrationBannerProps {
  integration: IntegrationStatus | null;
  maintenanceMode?: MaintenanceModeState;
  refreshing?: boolean;
  onRefresh?: () => void;
  onOpenSetup?: () => void;
}

export const IntegrationBanner: React.FC<IntegrationBannerProps> = ({
  integration,
  maintenanceMode,
  refreshing = false,
  onRefresh,
  onOpenSetup,
}) => {
  const showMaintenance = Boolean(maintenanceMode?.enabled);

  if (!integration && !showMaintenance) return null;

  const status = integration?.status ?? 'NOT_CONNECTED';
  const poller = integration?.poller;
  const pendingCount = integration?.webhook?.pendingUpdateCount ?? 0;

  const livePollingHealthy = Boolean(
    integration?.botConnected &&
      !integration.webhookConnected &&
      poller?.started &&
      !poller.pausedForWebhook &&
      !poller.lastError
  );

  const isWebhookLive = status === 'CONNECTED' && Boolean(integration?.webhookConnected);

  const statusConfig = isWebhookLive
    ? {
        wrap: 'border-white/15 bg-[#09090c] text-white',
        accentBar: 'bg-emerald-500',
        icon: <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />,
        label: 'TELEGRAM WEBHOOK LIVE',
        badgeClass: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
        detail: integration?.reason || 'Webhook active and receiving real-time updates.',
        setupLabel: 'Webhook Setup',
      }
    : livePollingHealthy
      ? {
          wrap: 'border-purple-500/40 bg-[#090910] text-white shadow-[0_0_24px_-8px_rgba(168,85,247,0.3)]',
          accentBar: 'bg-gradient-to-b from-amber-400 via-purple-500 to-sky-400',
          icon: <Activity className="h-4 w-4 shrink-0 text-sky-400" />,
          label: 'BOT ONLINE · LIVE POLLING',
          badgeClass: 'border-sky-400/40 bg-sky-500/15 text-sky-300',
          detail: `${
            integration?.totalImplementedCommands ?? 240
          } commands active${pendingCount > 0 ? ` · Draining ${pendingCount.toLocaleString()} queued updates` : ' · Queue clear'}${
            poller?.lastPollAt
              ? ` · Last poll ${new Date(poller.lastPollAt).toLocaleTimeString()}`
              : ''
          }`,
          setupLabel: 'Webhook Setup',
        }
      : status === 'PARTIAL'
        ? {
            wrap: 'border-amber-400/45 bg-[#0d0b09] text-white',
            accentBar: 'bg-amber-400',
            icon: <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />,
            label: poller?.pausedForWebhook
              ? 'BOT PAUSED · WEBHOOK RECOVERY PENDING'
              : 'BOT CONNECTED · ATTENTION REQUIRED',
            badgeClass: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
            detail:
              poller?.lastError ||
              integration?.webhook?.lastErrorMessage ||
              integration?.reason ||
              'Webhook not yet registered.',
            setupLabel: 'Setup & Webhook',
          }
        : {
            wrap: 'border-rose-500/45 bg-[#12080d] text-white',
            accentBar: 'bg-rose-500',
            icon: <XCircle className="h-4 w-4 shrink-0 text-rose-400" />,
            label: 'TELEGRAM OFFLINE',
            badgeClass: 'border-rose-500/50 bg-rose-600/20 text-rose-200',
            detail: integration?.reason || 'Bot token not configured or unreachable.',
            setupLabel: 'Setup & Webhook',
          };

  return (
    <div className="space-y-2.5">
      {showMaintenance && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/45 bg-gradient-to-r from-amber-500/20 via-purple-600/20 to-amber-500/10 px-4 py-2.5 text-amber-100 shadow-sm">
          <div className="flex items-center gap-2.5 text-xs font-medium">
            <Wrench className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              <strong className="font-bold text-amber-300">Maintenance Mode Active:</strong>{' '}
              {maintenanceMode?.message ||
                'Read-only browsing is available while updates are in progress.'}
            </span>
          </div>
        </div>
      )}

      {integration && (
        <div
          className={`relative overflow-hidden rounded-2xl border px-4 py-3 shadow-sm ${statusConfig.wrap}`}
        >
          <div className={`absolute inset-y-0 left-0 w-1 ${statusConfig.accentBar}`} />
          <div className="flex flex-wrap items-center justify-between gap-3 pl-1.5">
            <div className="flex min-w-0 items-start gap-2.5 sm:items-center">
              <div className="mt-0.5 sm:mt-0">{statusConfig.icon}</div>
              <div className="min-w-0 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wider uppercase ${statusConfig.badgeClass}`}
                  >
                    {statusConfig.label}
                  </span>
                  {integration.bot?.username && (
                    <span className="font-mono text-[11px] font-semibold text-amber-300">
                      @{integration.bot.username}
                    </span>
                  )}
                  <span className="hidden text-white/30 sm:inline">·</span>
                  <span className="text-zinc-300">{statusConfig.detail}</span>
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {onOpenSetup && !isWebhookLive && (
                <button
                  type="button"
                  onClick={onOpenSetup}
                  className="glass-btn-neon-purple rounded-xl px-3 py-1.5 text-xs font-semibold"
                >
                  {statusConfig.setupLabel}
                </button>
              )}
              {onRefresh && (
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={refreshing}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/25 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white transition hover:border-amber-400/60 hover:bg-white/10 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin text-sky-400' : 'text-amber-300'}`} />
                  Recheck
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
