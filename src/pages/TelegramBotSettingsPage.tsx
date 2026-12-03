import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  Save,
  ShieldCheck,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type { ConnectedBotRecord } from '../types/api';

interface TelegramBotSettingsPageProps {
  onNavigateAuth: () => void;
}

export const TelegramBotSettingsPage: React.FC<TelegramBotSettingsPageProps> = ({
  onNavigateAuth,
}) => {
  const { user, profile, getIdToken } = useAuth();
  const [bots, setBots] = useState<ConnectedBotRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Form states for adding / replacing token
  const [newTokenInput, setNewTokenInput] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    botName?: string;
    username?: string | null;
    error?: string | null;
  } | null>(null);

  // Delete confirmation modal state
  const [deleteModalBotId, setDeleteModalBotId] = useState<number | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');

  const loadData = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const token = await getIdToken();
      const res = await apiRequest<{ bots: ConnectedBotRecord[] }>('/api/bots', { token });
      setBots(res.bots || []);
    } catch (err) {
      console.error('Failed to load bot settings:', err);
      setError('Unable to load connected bot settings.');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleTestToken = async () => {
    if (!newTokenInput.trim()) {
      setError('Please enter a Telegram bot token to test.');
      return;
    }
    try {
      setBusy('testing');
      setError(null);
      setTestResult(null);
      const token = await getIdToken();
      const res = await apiRequest<{
        ok: boolean;
        bot?: { firstName: string; username: string | null; id: string };
        error?: string;
      }>('/api/bots/connect', {
        token,
        method: 'POST',
        body: {
          botToken: newTokenInput.trim(),
          dryRunTestOnly: true,
        },
      });

      if (res.ok && res.bot) {
        setTestResult({
          ok: true,
          botName: res.bot.firstName,
          username: res.bot.username,
        });
        setNotice(`Token verified successfully for @${res.bot.username || res.bot.firstName}!`);
      } else {
        setTestResult({
          ok: false,
          error: res.error || 'Token validation failed via Telegram getMe API.',
        });
        setError(res.error || 'Invalid Telegram bot token.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestResult({ ok: false, error: msg });
      setError(`Token test error: ${msg}`);
    } finally {
      setBusy(null);
    }
  };

  const handleSaveToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTokenInput.trim()) {
      setError('Please enter a valid Telegram Bot Token.');
      return;
    }

    try {
      setBusy('saving');
      setError(null);
      setNotice(null);
      const token = await getIdToken();
      const res = await apiRequest<{ ok: boolean; bot: ConnectedBotRecord; error?: string }>(
        '/api/bots/connect',
        {
          token,
          method: 'POST',
          body: {
            botToken: newTokenInput.trim(),
            preferredMode: 'auto',
          },
        }
      );

      if (res.ok) {
        setNotice(`Successfully connected and activated bot: ${res.bot.displayName} (@${res.bot.username || res.bot.telegramBotId})`);
        setNewTokenInput('');
        setTestResult(null);
        await loadData();
      } else {
        setError(res.error || 'Failed to connect bot token.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`Failed to save token: ${msg}`);
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteBot = async () => {
    if (!deleteModalBotId) return;
    if (deleteConfirmText.trim().toUpperCase() !== 'CONFIRM') {
      setError('Please type CONFIRM to authorize bot token deletion.');
      return;
    }

    try {
      setBusy('deleting');
      setError(null);
      const token = await getIdToken();
      await apiRequest(`/api/bots/${deleteModalBotId}`, {
        token,
        method: 'DELETE',
      });
      setNotice('Bot token deleted and server secret removed successfully.');
      setDeleteModalBotId(null);
      setDeleteConfirmText('');
      await loadData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`Failed to delete bot token: ${msg}`);
    } finally {
      setBusy(null);
    }
  };

  if (!user) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center p-6 text-center">
        <div className="rounded-2xl border border-amber-500/30 bg-neutral-900 p-8 shadow-2xl max-w-md">
          <KeyRound className="mx-auto mb-4 h-12 w-12 text-amber-400" />
          <h2 className="text-xl font-bold text-white">Authentication Required</h2>
          <p className="mt-2 text-sm text-neutral-400">
            Please log in with your authorized owner account to manage Telegram Bot tokens.
          </p>
          <button
            type="button"
            onClick={onNavigateAuth}
            className="mt-6 w-full rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-bold text-neutral-950 transition-colors hover:bg-amber-400 shadow-lg shadow-amber-500/20"
          >
            Sign In Now
          </button>
        </div>
      </div>
    );
  }

  const primaryBot = bots.find((b) => b.isPrimary) || bots[0];

  return (
    <div className="space-y-8 pb-12">
      {/* Header Banner */}
      <div className="relative overflow-hidden rounded-2xl border border-amber-500/40 bg-gradient-to-r from-neutral-900 via-neutral-950 to-neutral-900 p-6 shadow-2xl">
        <div className="absolute top-0 right-0 -mt-4 -mr-4 h-32 w-32 rounded-full bg-amber-500/10 blur-2xl pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-amber-400 text-xs font-bold uppercase tracking-wider mb-1">
              <KeyRound className="h-4 w-4" />
              KRISH GROUP RANKING PRO — SECURE VAULT
            </div>
            <h1 className="text-2xl md:text-3xl font-black text-white tracking-tight">
              Telegram Bot Token Settings
            </h1>
            <p className="text-sm text-neutral-400 mt-1 max-w-2xl">
              Manage production Telegram bot tokens securely with server-side encryption, automated Telegram <code className="text-amber-300">getMe</code> validation, and instant webhook synchronization.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={loadData}
              disabled={loading}
              className="flex items-center gap-2 rounded-xl border border-neutral-700 bg-neutral-800 px-4 py-2 text-xs font-bold text-neutral-200 transition-colors hover:bg-neutral-700 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin text-amber-400' : ''}`} />
              Refresh Status
            </button>
          </div>
        </div>
      </div>

      {/* Alerts */}
      {error && (
        <div className="flex items-center gap-3 rounded-xl border border-red-500/50 bg-red-950/40 p-4 text-sm text-red-200 shadow-lg backdrop-blur-md">
          <AlertTriangle className="h-5 w-5 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-center gap-3 rounded-xl border border-emerald-500/50 bg-emerald-950/40 p-4 text-sm text-emerald-200 shadow-lg backdrop-blur-md">
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />
          <span>{notice}</span>
        </div>
      )}

      {/* Grid Status & Form */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left Column: Active Bot Status & Details */}
        <div className="lg:col-span-1 space-y-6">
          <div className="rounded-2xl border border-neutral-800 bg-neutral-900/90 p-6 shadow-xl backdrop-blur-md">
            <div className="flex items-center justify-between pb-4 border-b border-neutral-800">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <Bot className="h-5 w-5 text-amber-400" />
                Active Bot Status
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${
                  primaryBot?.isActive
                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                    : 'bg-amber-500/10 text-amber-400 border border-amber-500/30'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${primaryBot?.isActive ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
                {primaryBot?.isActive ? 'CONNECTED' : 'DISCONNECTED'}
              </span>
            </div>

            {primaryBot ? (
              <div className="mt-4 space-y-4 text-sm">
                <div>
                  <span className="text-xs text-neutral-400 uppercase tracking-wider">Bot Name</span>
                  <p className="font-semibold text-white text-base mt-0.5">{primaryBot.displayName}</p>
                </div>
                <div>
                  <span className="text-xs text-neutral-400 uppercase tracking-wider">Username</span>
                  <p className="font-mono text-amber-300 font-medium mt-0.5">
                    {primaryBot.username ? `@${primaryBot.username}` : `@cchatfightbot`}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-neutral-400 uppercase tracking-wider">Telegram Bot ID</span>
                  <p className="font-mono text-neutral-300 mt-0.5">{primaryBot.telegramBotId}</p>
                </div>
                <div>
                  <span className="text-xs text-neutral-400 uppercase tracking-wider">Token Fingerprint</span>
                  <p className="font-mono text-neutral-400 text-xs mt-0.5 bg-neutral-950 px-2.5 py-1.5 rounded border border-neutral-800">
                    {primaryBot.tokenFingerprint || '••••••••••••••••'}
                  </p>
                </div>
                <div>
                  <span className="text-xs text-neutral-400 uppercase tracking-wider">Runtime Mode</span>
                  <p className="text-neutral-200 mt-0.5 font-medium uppercase text-xs">
                    {primaryBot.runtimeMode} ({primaryBot.runtimeStatus})
                  </p>
                </div>
                <div>
                  <span className="text-xs text-neutral-400 uppercase tracking-wider">Last Connection Check</span>
                  <p className="text-neutral-300 mt-0.5 text-xs">
                    {primaryBot.lastVerifiedAt ? new Date(primaryBot.lastVerifiedAt).toLocaleString() : 'Just now'}
                  </p>
                </div>

                <div className="pt-4 border-t border-neutral-800 flex items-center justify-between">
                  <span className="text-xs text-neutral-400">Multiple Bot Instances</span>
                  <span className="text-xs font-bold text-amber-400">{bots.length} Configured</span>
                </div>

                <button
                  type="button"
                  onClick={() => setDeleteModalBotId(primaryBot.id)}
                  className="w-full mt-2 flex items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-950/20 px-4 py-2.5 text-xs font-bold text-red-300 transition-colors hover:bg-red-900/40"
                >
                  <Trash2 className="h-4 w-4" />
                  Delete Bot Token
                </button>
              </div>
            ) : (
              <div className="py-8 text-center text-neutral-400">
                <AlertTriangle className="mx-auto h-8 w-8 text-amber-400 mb-2 opacity-80" />
                <p className="text-sm">No active Telegram bot configured.</p>
                <p className="text-xs text-neutral-500 mt-1">Add your bot token below to get started.</p>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Add / Replace Token Form & Test Suite */}
        <div className="lg:col-span-2 space-y-6">
          <div className="rounded-2xl border border-amber-500/30 bg-neutral-900/90 p-6 shadow-xl backdrop-blur-md">
            <h2 className="text-lg font-bold text-white flex items-center gap-2 mb-2">
              <Zap className="h-5 w-5 text-amber-400" />
              Add or Replace Telegram Bot Token
            </h2>
            <p className="text-sm text-neutral-400 mb-6">
              Enter your new bot token obtained from <span className="text-amber-300 font-mono">@BotFather</span>. The token is validated via Telegram <code className="text-amber-300">getMe</code> before saving, and webhooks are updated automatically without interrupting live services.
            </p>

            <form onSubmit={handleSaveToken} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-neutral-300 uppercase tracking-wider mb-1.5">
                  Telegram Bot Token (Secret)
                </label>
                <div className="relative">
                  <input
                    type={showToken ? 'text' : 'password'}
                    value={newTokenInput}
                    onChange={(e) => setNewTokenInput(e.target.value)}
                    placeholder="123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ..."
                    className="w-full rounded-xl border border-neutral-700 bg-neutral-950 px-4 py-3 pr-12 text-sm font-mono text-white placeholder-neutral-600 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken(!showToken)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white"
                  >
                    {showToken ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                  </button>
                </div>
                <p className="text-xs text-neutral-500 mt-1.5">
                  Never shared with frontend storage or public logs. Stored encrypted server-side.
                </p>
              </div>

              {testResult && (
                <div
                  className={`rounded-xl p-4 border text-sm ${
                    testResult.ok
                      ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                      : 'border-red-500/40 bg-red-950/30 text-red-200'
                  }`}
                >
                  {testResult.ok ? (
                    <div className="flex items-center gap-2 font-medium">
                      <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0" />
                      <span>
                        Verified Bot: <strong className="text-white">{testResult.botName}</strong> (@
                        {testResult.username || 'unknown'})
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 font-medium">
                      <AlertTriangle className="h-5 w-5 text-red-400 shrink-0" />
                      <span>Validation Error: {testResult.error}</span>
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-col sm:flex-row items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleTestToken}
                  disabled={busy !== null || !newTokenInput.trim()}
                  className="w-full sm:w-auto flex items-center justify-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-5 py-3 text-sm font-bold text-amber-300 transition-colors hover:bg-amber-500/20 disabled:opacity-50"
                >
                  <Terminal className="h-4 w-4" />
                  {busy === 'testing' ? 'Testing getMe...' : 'Test Token Connection'}
                </button>

                <button
                  type="submit"
                  disabled={busy !== null || !newTokenInput.trim()}
                  className="w-full sm:flex-1 flex items-center justify-center gap-2 rounded-xl bg-amber-500 px-6 py-3 text-sm font-bold text-neutral-950 transition-colors hover:bg-amber-400 shadow-lg shadow-amber-500/20 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" />
                  {busy === 'saving' ? 'Connecting & Configuring Webhook...' : 'Save & Activate New Token'}
                </button>
              </div>
            </form>
          </div>

          {/* Security & Multi-Bot Architecture Note */}
          <div className="rounded-2xl border border-neutral-800 bg-neutral-900/90 p-6 shadow-xl backdrop-blur-md space-y-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              Enterprise Security & Architecture
            </h3>
            <ul className="text-xs text-neutral-400 space-y-2 list-disc list-inside">
              <li>Tokens are encrypted before being persisted in secure database columns.</li>
              <li>Existing rankings, group history, campaigns, and user analytics remain 100% intact during token replacements.</li>
              <li>Multiple bot configuration allows seamless cluster rotation without downtime.</li>
            </ul>
          </div>
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      {deleteModalBotId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-red-500/40 bg-neutral-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-red-400">
              <AlertTriangle className="h-6 w-6 shrink-0" />
              <h3 className="text-lg font-bold text-white">Delete Bot Token Confirmation</h3>
            </div>
            <p className="text-sm text-neutral-300">
              This will remove the Telegram bot token and disconnect the active bot session. Historical rankings, groups, and analytics will be preserved.
            </p>
            <div>
              <label className="block text-xs font-bold text-neutral-400 uppercase mb-1">
                Type <strong className="text-red-400">CONFIRM</strong> to proceed
              </label>
              <input
                type="text"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder="CONFIRM"
                className="w-full rounded-xl border border-neutral-700 bg-neutral-950 px-4 py-2 text-sm text-white font-mono focus:border-red-500 focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setDeleteModalBotId(null);
                  setDeleteConfirmText('');
                }}
                className="rounded-xl border border-neutral-700 bg-neutral-800 px-4 py-2 text-xs font-bold text-neutral-200 hover:bg-neutral-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteBot}
                disabled={busy === 'deleting' || deleteConfirmText.trim().toUpperCase() !== 'CONFIRM'}
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-500 disabled:opacity-50 shadow-lg shadow-red-600/20"
              >
                {busy === 'deleting' ? 'Deleting...' : 'Permanently Delete Token'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
