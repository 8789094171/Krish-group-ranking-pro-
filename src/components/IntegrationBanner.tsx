import React from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, Wrench, XCircle } from 'lucide-react';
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
  const livePollingHealthy = Boolean(
    integration?.botConnected &&
      !integration.webhookConnected &&
      integration.poller?.started &&
      !integration.poller.pausedForWebhook &&
      !integration.poller.lastError
  );

  const statusConfig =
    status === 'CONNECTED'
      ? {
          wrap: 'border-emerald-400/30 bg-emerald-500/10 text-emerald-100',
          icon: <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />,
          label: 'TELEGRAM CONNECTED',
          detail: integration?.reason || 'Webhook active.',
          setupLabel: 'Webhook Setup',
        }
      : livePollingHealthy
        ? {
            wrap: 'border-cyan-400/30 bg-cyan-500/10 text-slate-100',
            icon: <CheckCircle2 className="h-4 w-4 shrink-0 text-cyan-400" />,
            label: 'BOT CONNECTED · LIVE POLLING ACTIVE',
            detail: `Processing real-time updates via conflict-safe polling · ${
              integration?.totalImplementedCommands ?? 208
            } commands active`,
            setupLabel: 'Webhook Setup',
          }
        : status === 'PARTIAL'
          ? {
              wrap: 'border-amber-400/30 bg-amber-500/10 text-amber-100',
              icon: <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />,
              label: 'BOT CONNECTED · POLLING / WEBHOOK PENDING',
              detail: integration?.reason || 'Webhook not yet registered.',
              setupLabel: 'Setup & Webhook',
            }
          : {
              wrap: 'border-rose-400/35 bg-rose-500/12 text-rose-100',
              icon: <XCircle className="h-4 w-4 shrink-0 text-rose-400" />,
              label: 'TELEGRAM NOT CONNECTED',
              detail: integration?.reason || 'Bot token not configured.',
              setupLabel: 'Setup & Webhook',
            };

  return (
    <div className="space-y-2.5">
      {showMaintenance && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-400/40 bg-rose-600/80 px-4 py-2.5 text-white backdrop-blur-md">
          <div className="flex items-center gap-2.5 text-xs font-medium">
            <Wrench className="h-4 w-4 shrink-0" />
            <span>
              <strong className="font-bold">Maintenance Mode Active:</strong>{' '}
              {maintenanceMode?.message ||
                'Read-only browsing is available while updates are in progress.'}
            </span>
          </div>
        </div>
      )}

      {integration && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5 backdrop-blur-md ${statusConfig.wrap}`}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {statusConfig.icon}
            <div className="min-w-0 text-xs">
              <span className="font-bold tracking-wide">{statusConfig.label}</span>
              {integration.bot?.username && (
                <span className="ml-2 font-mono text-[11px] text-cyan-300">
                  @{integration.bot.username}
                </span>
              )}
              <span className="mx-2 opacity-40">·</span>
              <span className="text-slate-300">{statusConfig.detail}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onOpenSetup && status !== 'CONNECTED' && (
              <button
                type="button"
                onClick={onOpenSetup}
                className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-white/20"
              >
                {statusConfig.setupLabel}
              </button>
            )}
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-white/20 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
                Recheck
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
