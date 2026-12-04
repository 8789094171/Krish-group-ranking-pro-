import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Megaphone,
  Radio,
  RefreshCw,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type {
  DetectedDestination,
  IntegrationStatus,
  RegisteredChannelDestination,
} from '../types/api';

interface DirectConnectModalProps {
  open: boolean;
  initialMode?: 'group' | 'channel';
  integration: IntegrationStatus | null;
  onClose: () => void;
  onGroupConnected: (groupId: number) => void;
  onChannelConnected: (channelId: number) => void;
  onNavigateAuth: () => void;
}

const COUNTRY_OPTIONS = [
  { code: '', label: 'Global / Unspecified' },
  { code: 'IN', label: 'India (IN)' },
  { code: 'US', label: 'United States (US)' },
  { code: 'GB', label: 'United Kingdom (GB)' },
  { code: 'AE', label: 'UAE (AE)' },
  { code: 'SG', label: 'Singapore (SG)' },
  { code: 'DE', label: 'Germany (DE)' },
  { code: 'CA', label: 'Canada (CA)' },
  { code: 'AU', label: 'Australia (AU)' },
  { code: 'ID', label: 'Indonesia (ID)' },
  { code: 'BR', label: 'Brazil (BR)' },
  { code: 'RU', label: 'Russia (RU)' },
  { code: 'PK', label: 'Pakistan (PK)' },
  { code: 'BD', label: 'Bangladesh (BD)' },
  { code: 'NP', label: 'Nepal (NP)' },
];

const CATEGORY_OPTIONS = [
  'General',
  'Community',
  'Tech & Dev',
  'Crypto & Finance',
  'Gaming',
  'Education',
  'News & Media',
  'Entertainment',
  'Business',
];

export const DirectConnectModal: React.FC<DirectConnectModalProps> = ({
  open,
  initialMode = 'group',
  integration,
  onClose,
  onGroupConnected,
  onChannelConnected,
  onNavigateAuth,
}) => {
  const { user, getIdToken } = useAuth();
  const [mode, setMode] = useState<'group' | 'channel'>(initialMode);
  const [identifier, setIdentifier] = useState('');
  const [countryCode, setCountryCode] = useState('');
  const [category, setCategory] = useState('Community');
  const [detected, setDetected] = useState<DetectedDestination[]>([]);
  const [loadingDetected, setLoadingDetected] = useState(false);
  const [syncingUpdates, setSyncingUpdates] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setError(null);
      setSuccessMsg(null);
    }
  }, [open, initialMode]);

  const loadDetected = useCallback(async () => {
    if (!user) return;
    setLoadingDetected(true);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ destinations: DetectedDestination[] }>(
        `/api/telegram/detected-destinations?type=${mode}`,
        { token }
      );
      setDetected(res.destinations || []);
    } catch {
      setDetected([]);
    } finally {
      setLoadingDetected(false);
    }
  }, [user, getIdToken, mode]);

  useEffect(() => {
    if (open && user) {
      loadDetected();
    }
  }, [open, user, loadDetected]);

  if (!open) return null;

  const botUsername = integration?.bot?.username || null;
  const botConnected = Boolean(integration?.botConnected && botUsername);

  const addGroupLink = botUsername
    ? `https://t.me/${botUsername}?startgroup=krishrank&admin=manage_chat+delete_messages+pin_messages+invite_users`
    : null;
  const addChannelLink = botUsername
    ? `https://t.me/${botUsername}?startchannel=krishrank&admin=post_messages+edit_messages+delete_messages+pin_messages`
    : null;

  const handleSyncAndDetect = async () => {
    if (!user) return;
    setSyncingUpdates(true);
    setError(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/telegram/sync-updates', {
        method: 'POST',
        token,
      });
      await loadDetected();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sync pending Telegram updates.');
    } finally {
      setSyncingUpdates(false);
    }
  };

  const handleVerifyAndConnect = async (chatIdOverride?: string) => {
    const target = (chatIdOverride ?? identifier).trim();
    if (!target) {
      setError(
        mode === 'group'
          ? 'Select a detected group above or enter a Telegram Group ID (e.g. -100...) / @username.'
          : 'Select a detected channel above or enter a Telegram Channel @username or ID (-100...).'
      );
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccessMsg(null);

    try {
      const token = await getIdToken();
      if (mode === 'group') {
        const lbRes = await apiRequest<{
          entries: Array<{ id: number; telegramChatId: string; title: string }>;
        }>('/api/leaderboard?period=all_time&tier=all');
        const matched = lbRes.entries?.find((e) => e.telegramChatId === target);
        if (matched) {
          setSuccessMsg(`Opened auto-activated group "${matched.title}".`);
          setIdentifier('');
          onGroupConnected(matched.id);
          return;
        }
        await apiRequest('/api/telegram/sync-updates', { method: 'POST', token });
        const lbRetry = await apiRequest<{
          entries: Array<{ id: number; telegramChatId: string; title: string }>;
        }>('/api/leaderboard?period=all_time&tier=all');
        const matchedRetry = lbRetry.entries?.find((e) => e.telegramChatId === target);
        if (matchedRetry) {
          setSuccessMsg(`Opened auto-activated group "${matchedRetry.title}".`);
          setIdentifier('');
          onGroupConnected(matchedRetry.id);
          return;
        }
        setError('Group is still syncing from Telegram. Click Refresh Active Groups in a moment.');
      } else {
        const res = await apiRequest<{ channel: RegisteredChannelDestination }>(
          '/api/channels/connect',
          {
            method: 'POST',
            token,
            body: {
              channelIdentifier: target,
              countryCode: countryCode || null,
              category,
            },
          }
        );
        setSuccessMsg(`Verified and connected channel "${res.channel.title}".`);
        setIdentifier('');
        onChannelConnected(res.channel.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Telegram verification failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-neutral-950/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="direct-connect-title"
    >
      <div className="w-full max-w-xl overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-neutral-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-red-600 text-white">
              {mode === 'group' ? <Users className="h-4.5 w-4.5" /> : <Radio className="h-4.5 w-4.5" />}
            </div>
            <div>
              <h2 id="direct-connect-title" className="font-display text-base font-bold text-neutral-900">
                Direct Telegram Connection
              </h2>
              <p className="text-xs text-neutral-500">
                Add @{botUsername || 'bot'} directly in Telegram and verify permissions live.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-2 border-b border-neutral-200 bg-neutral-50 p-1.5">
          <button
            type="button"
            onClick={() => {
              setMode('group');
              setError(null);
            }}
            className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-semibold transition-colors ${
              mode === 'group'
                ? 'bg-red-600 text-white shadow-xs'
                : 'text-neutral-600 hover:text-neutral-900'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            Direct Add Group
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('channel');
              setError(null);
            }}
            className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-semibold transition-colors ${
              mode === 'channel'
                ? 'bg-red-600 text-white shadow-xs'
                : 'text-neutral-600 hover:text-neutral-900'
            }`}
          >
            <Megaphone className="h-3.5 w-3.5" />
            Direct Add Channel
          </button>
        </div>

        <div className="max-h-[75vh] space-y-5 overflow-y-auto px-6 py-5">
          {!user ? (
            <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-5 text-center">
              <p className="text-sm font-semibold text-neutral-900">Sign in required</p>
              <p className="mt-1 text-xs text-neutral-600">
                Sign in so connected Telegram groups and channels are bound securely to your account for management and broadcasts.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onNavigateAuth();
                }}
                className="mt-4 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
              >
                Sign In to Continue
              </button>
            </div>
          ) : (
            <>
              {/* Step 1: Direct Telegram Deep-Link */}
              <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold tracking-wide text-red-700 uppercase">
                      {mode === 'group'
                        ? 'Step 1 · Add Bot to Telegram Group (Auto-Activation)'
                        : 'Step 1 · Add Bot Directly in Telegram'}
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-neutral-600">
                      {mode === 'group'
                        ? `Open Telegram and add @${botUsername || 'your_bot'} to your group. The bot automatically verifies your group, activates ranking tracking, and displays it on the dashboard — no manual registration or approval needed.`
                        : `Open Telegram and add @${botUsername || 'your_bot'} as an administrator with Post Messages permission to your channel.`}
                    </p>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {botConnected && (mode === 'group' ? addGroupLink : addChannelLink) ? (
                    <a
                      href={(mode === 'group' ? addGroupLink : addChannelLink)!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      {mode === 'group' ? `Add @${botUsername} to Group` : `Add @${botUsername} to Channel`}
                    </a>
                  ) : (
                    <span className="text-xs font-medium text-red-700">
                      Telegram bot is NOT CONNECTED. Configure TELEGRAM_BOT_TOKEN on the server first.
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={handleSyncAndDetect}
                    disabled={syncingUpdates || !botConnected}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${syncingUpdates ? 'animate-spin' : ''}`} />
                    {mode === 'group' ? 'Refresh Active Groups' : 'Detect Added Channels'}
                  </button>
                </div>
              </div>

              {/* Step 2: Live Detected Destinations */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-xs font-bold tracking-wide text-neutral-700 uppercase">
                    {mode === 'group'
                      ? 'Step 2 · Live Auto-Activated Groups'
                      : 'Step 2 · Live Detected Channels'}
                  </p>
                  {loadingDetected && (
                    <span className="text-[11px] text-neutral-500">Scanning…</span>
                  )}
                </div>

                {detected.length > 0 ? (
                  <div className="space-y-2">
                    {detected.map((d) => (
                      <div
                        key={d.telegramChatId}
                        className="flex items-center justify-between gap-3 rounded-lg border border-neutral-200 bg-white px-3.5 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-neutral-900">{d.title}</p>
                          <p className="font-mono text-[11px] text-neutral-500">
                            {d.username ? `@${d.username} · ` : ''}
                            {d.telegramChatId} · {d.botStatus}
                          </p>
                        </div>
                        {mode === 'group' ? (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => handleVerifyAndConnect(d.telegramChatId)}
                            className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            Open Group
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => handleVerifyAndConnect(d.telegramChatId)}
                            className="shrink-0 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                          >
                            Verify & Connect
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="rounded-lg border border-dashed border-neutral-300 px-3.5 py-3 text-xs text-neutral-500">
                    {mode === 'group'
                      ? 'Add the bot to any Telegram group above — it activates automatically, sends the activation message in chat, and begins live ranking immediately.'
                      : 'No new channels auto-detected in this session yet. Click Add to Channel above, then press Detect — or verify directly by @username / chat ID below.'}
                  </p>
                )}
              </div>

              {mode === 'group' && (
                <div className="flex items-center justify-end border-t border-neutral-200 pt-4">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg bg-neutral-900 px-4 py-2 text-xs font-semibold text-white hover:bg-neutral-800"
                  >
                    Done
                  </button>
                </div>
              )}

              {/* Step 3: Direct Channel Verification & Metadata */}
              {mode === 'channel' && (
              <div className="space-y-3 border-t border-neutral-200 pt-4">
                <p className="text-xs font-bold tracking-wide text-neutral-700 uppercase">
                  Step 3 · Verify Channel via Telegram API
                </p>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-neutral-700">
                    Channel @username or Chat ID
                  </label>
                  <input
                    type="text"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="@yourchannel or -1001234567890"
                    className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-mono text-sm text-neutral-900 placeholder:font-sans placeholder:text-neutral-400 focus:border-red-600 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-neutral-700">
                      Country (for Country-wise Ranking)
                    </label>
                    <select
                      value={countryCode}
                      onChange={(e) => setCountryCode(e.target.value)}
                      className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-900 focus:border-red-600 focus:outline-none"
                    >
                      {COUNTRY_OPTIONS.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-neutral-700">Category</label>
                    <select
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-900 focus:border-red-600 focus:outline-none"
                    >
                      {CATEGORY_OPTIONS.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {error && (
                  <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                    <span>{error}</span>
                  </div>
                )}

                {successMsg && (
                  <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                    <span>{successMsg}</span>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={submitting || !botConnected}
                    onClick={() => handleVerifyAndConnect()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {submitting ? 'Verifying with Telegram…' : 'Verify Connection'}
                  </button>
                </div>
              </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
