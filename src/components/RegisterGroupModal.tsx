import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiRequest } from '../lib/api';
import type { IntegrationStatus } from '../types/api';

interface RegisterGroupModalProps {
  open: boolean;
  integration: IntegrationStatus | null;
  onClose: () => void;
  onRegistered: (groupId: number) => void;
  onNavigateAuth: () => void;
}

export const RegisterGroupModal: React.FC<RegisterGroupModalProps> = ({
  open,
  integration,
  onClose,
  onRegistered,
  onNavigateAuth,
}) => {
  const { profile } = useAuth();
  const [chatIdentifier, setChatIdentifier] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successTitle, setSuccessTitle] = useState<string | null>(null);

  if (!open) return null;

  const isBotReady = Boolean(integration?.botConnected);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatIdentifier.trim()) {
      setError('Enter a real Telegram group ID (e.g. -1001234567890) or public @username.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccessTitle(null);

    try {
      const res = await apiRequest<{ group: { id: number; title: string } }>(
        '/api/groups/register',
        {
          method: 'POST',
          body: { chatIdentifier: chatIdentifier.trim() },
          requireAuth: true,
        }
      );
      setSuccessTitle(res.group.title);
      setChatIdentifier('');
      setTimeout(() => {
        setSuccessTitle(null);
        onRegistered(res.group.id);
      }, 900);
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Unable to verify and register Telegram group.';
      setError(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">
              Register Verified Telegram Group
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Only real Telegram groups where the authorized bot is already a member can be registered.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {!profile ? (
          <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-4">
            <p className="text-sm font-medium text-slate-900">Sign in required</p>
            <p className="mt-1 text-xs text-slate-600">
              Sign in with your account to register and audit Telegram groups against the live Bot API.
            </p>
            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigateAuth();
              }}
              className="mt-4 inline-flex items-center rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
            >
              Continue to Sign In
            </button>
          </div>
        ) : !isBotReady ? (
          <div className="mt-5 rounded-lg border border-red-200 bg-red-50 p-4">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="h-4 w-4 text-red-700 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-semibold text-red-900">
                  Telegram Bot API is NOT CONNECTED
                </p>
                <p className="mt-1 text-xs text-red-800 leading-relaxed">
                  Configure <code className="font-mono">TELEGRAM_BOT_TOKEN</code> and{' '}
                  <code className="font-mono">TELEGRAM_WEBHOOK_SECRET</code> in server secrets first.
                  Group registration performs live Telegram <code className="font-mono">getChat</code>{' '}
                  and <code className="font-mono">getChatMember</code> verification and never accepts
                  unverified entries.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              {integration?.bot?.username && (
                <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3.5 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="text-xs text-slate-700">
                    <p className="font-semibold text-slate-900">
                      Step 1: Add @{integration.bot.username} to your Telegram group
                    </p>
                    <p className="mt-0.5 text-slate-500">
                      Promote the bot to Administrator to track messages and member joins/leaves.
                    </p>
                  </div>
                  <a
                    href={`https://t.me/${integration.bot.username.replace(/^@/, '')}?startgroup=true`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    Add Bot to Group
                  </a>
                </div>
              )}

              <label
                htmlFor="telegram-chat-id"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Step 2: Enter Telegram Group ID or Public @Username
              </label>
              <input
                id="telegram-chat-id"
                type="text"
                value={chatIdentifier}
                onChange={(e) => setChatIdentifier(e.target.value)}
                placeholder="-1001234567890 or @your_group_username"
                className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                disabled={submitting}
              />
              <p className="mt-1.5 text-xs text-slate-500">
                Or click <strong>Sync Pending</strong> on the Dashboard after adding{' '}
                <span className="font-mono text-slate-700">
                  @{integration?.bot?.username || 'authorized_bot'}
                </span>{' '}
                to auto-discover and verify the group from live Telegram updates.
              </p>
            </div>

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 flex items-start gap-2 text-xs text-red-800">
                <AlertCircle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {successTitle && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 flex items-center gap-2 text-xs text-emerald-800">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>Verified and registered "{successTitle}" via Telegram Bot API.</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-60 cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Verifying with Telegram...
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Verify & Register Group
                  </>
                )}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
