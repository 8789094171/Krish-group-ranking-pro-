import React from 'react';
import {
  CheckCircle2,
  ExternalLink,
  HelpCircle,
  RefreshCw,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { IntegrationStatus } from '../types/api';

interface SetupGuidePageProps {
  integration: IntegrationStatus | null;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenConnect: (mode: 'group' | 'channel') => void;
}

const BOT_COMMANDS = [
  { cmd: '/start', scope: 'All Users', desc: 'Welcome message + direct button to open KRISH GROUP RANKING PRO.' },
  { cmd: '/help', scope: 'All Users', desc: 'List available ranking, group rules, and admin commands.' },
  { cmd: '/rank', scope: 'All Users', desc: 'Show live verified rank, score, and member count for the current group.' },
  { cmd: '/top', scope: 'All Users', desc: 'Display the live Top 10 verified Telegram groups from PostgreSQL.' },
  { cmd: '/stats', scope: 'All Users', desc: 'Show live platform-wide verified groups, members, and activity stats.' },
  { cmd: '/rules', scope: 'All Users', desc: 'Display the group’s custom moderation rules configured in Group Management.' },
  { cmd: '/broadcast', scope: 'Admin', desc: 'Open interactive broadcast management menu.' },
  { cmd: '/gbroadcast /gcast', scope: 'Admin', desc: 'Create & confirm a live Group Broadcast (reply to text/media or pass text).' },
  { cmd: '/cbroadcast /ccast', scope: 'Admin', desc: 'Create & confirm a live Channel Broadcast.' },
  { cmd: '/gstats /cstats', scope: 'Admin', desc: 'Real group or channel broadcast delivery statistics.' },
  { cmd: '/broadcaststats', scope: 'Admin', desc: 'Overall broadcast delivery metrics across groups and channels.' },
  { cmd: '/broadcastpause', scope: 'Admin', desc: 'Pause the active running broadcast job.' },
  { cmd: '/broadcastresume', scope: 'Admin', desc: 'Resume a paused broadcast job.' },
  { cmd: '/broadcaststop', scope: 'Admin', desc: 'Stop an active broadcast immediately.' },
  { cmd: '/broadcastcancel', scope: 'Admin', desc: 'Cancel a pending or scheduled broadcast.' },
  { cmd: '/broadcastpin', scope: 'Admin', desc: 'Pin sent broadcast messages where the bot has pin permissions.' },
  { cmd: '/groups /channels', scope: 'Admin', desc: 'List active verified groups or connected channels.' },
  { cmd: '/addchannel', scope: 'Admin', desc: 'Verify and connect an authorized Telegram channel (groups activate automatically on add).' },
];

export const SetupGuidePage: React.FC<SetupGuidePageProps> = ({
  integration,
  refreshing,
  onRefresh,
  onOpenConnect,
}) => {
  const botUsername = integration?.bot?.username;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold tracking-wider text-red-600 uppercase">
            Help Center & Bot Diagnostics
          </p>
          <h1 className="font-display text-2xl font-bold text-neutral-900">
            Help Center, Bot Commands & Webhook Setup
          </h1>
          <p className="text-xs text-neutral-500">
            Live Telegram Bot API verification, Direct Group/Channel onboarding, and full command reference.
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Recheck Live Telegram Status
        </button>
      </div>

      {/* Live Connection Checklist */}
      <section className="rounded-xl border border-neutral-200 bg-white p-6">
        <div className="mb-4 flex items-center gap-2">
          <HelpCircle className="h-4.5 w-4.5 text-red-600" />
          <h2 className="font-display text-base font-bold text-neutral-900">
            Live Telegram Integration Diagnostics
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          {[
            {
              label: 'TELEGRAM_BOT_TOKEN',
              ok: Boolean(integration?.telegramTokenConfigured),
              detail: integration?.telegramTokenConfigured ? 'Configured server-side' : 'Missing in server env',
            },
            {
              label: 'TELEGRAM_WEBHOOK_SECRET',
              ok: Boolean(integration?.webhookSecretConfigured),
              detail: integration?.webhookSecretConfigured ? 'Configured server-side' : 'Missing in server env',
            },
            {
              label: 'Telegram Bot (getMe)',
              ok: Boolean(integration?.botConnected),
              detail: botUsername ? `@${botUsername} (ID ${integration?.bot?.id})` : 'Not verified',
            },
            {
              label: 'Webhook Status',
              ok: Boolean(integration?.webhookConnected),
              detail: integration?.webhook?.url || 'Polling active / webhook not registered',
            },
          ].map((item) => (
            <div key={item.label} className="rounded-lg border border-neutral-200 p-3.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-neutral-900">{item.label}</span>
                {item.ok ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                ) : (
                  <XCircle className="h-4 w-4 text-red-600" />
                )}
              </div>
              <p className="mt-1 truncate font-mono text-[11px] text-neutral-500">{item.detail}</p>
            </div>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onOpenConnect('group')}
            className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
          >
            Add Bot to Group
          </button>
          <button
            type="button"
            onClick={() => onOpenConnect('channel')}
            className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
          >
            Direct Add Channel Wizard
          </button>
          {botUsername && (
            <a
              href={`https://t.me/${botUsername}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50"
            >
              Open @{botUsername} in Telegram <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </section>

      {/* Full Bot Command Reference */}
      <section className="rounded-xl border border-neutral-200 bg-white p-6">
        <div className="mb-4 flex items-center gap-2">
          <Terminal className="h-4.5 w-4.5 text-red-600" />
          <h2 className="font-display text-base font-bold text-neutral-900">
            Supported Telegram Bot Commands
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-[11px] font-semibold text-neutral-500 uppercase">
                <th className="px-3 py-2.5">Command</th>
                <th className="px-3 py-2.5">Access</th>
                <th className="px-3 py-2.5">Behavior</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {BOT_COMMANDS.map((c) => (
                <tr key={c.cmd}>
                  <td className="px-3 py-2.5 font-mono font-bold text-red-700">{c.cmd}</td>
                  <td className="px-3 py-2.5 font-semibold text-neutral-700">{c.scope}</td>
                  <td className="px-3 py-2.5 text-neutral-600">{c.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
