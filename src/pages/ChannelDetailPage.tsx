import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Megaphone,
  Radio,
  RefreshCw,
  Save,
  Unlink,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type { ChannelDetailResponse } from '../types/api';

interface ChannelDetailPageProps {
  channelId: number;
  onBack: () => void;
  onNavigateBroadcast: () => void;
}

export const ChannelDetailPage: React.FC<ChannelDetailPageProps> = ({
  channelId,
  onBack,
  onNavigateBroadcast,
}) => {
  const { user, getIdToken } = useAuth();
  const [data, setData] = useState<ChannelDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [countryCode, setCountryCode] = useState('');
  const [category, setCategory] = useState('General');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadChannel = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = user ? await getIdToken() : null;
      const res = await apiRequest<ChannelDetailResponse>(`/api/channels/${channelId}`, { token });
      setData(res);
      setCountryCode(res.channel.countryCode || '');
      setCategory(res.channel.category || 'General');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load channel details.');
    } finally {
      setLoading(false);
    }
  }, [channelId, user, getIdToken]);

  useEffect(() => {
    loadChannel();
  }, [loadChannel]);

  const handleVerify = async () => {
    if (!user) return;
    setVerifying(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/channels/${channelId}/verify`, { method: 'POST', token });
      setNotice('Verified channel metadata, subscriber count, and post/pin permissions from Telegram.');
      await loadChannel();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Channel verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/channels/${channelId}/settings`, {
        method: 'PATCH',
        token,
        body: {
          countryCode: countryCode.trim().toUpperCase() || null,
          category,
        },
      });
      setNotice('Channel metadata updated.');
      await loadChannel();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save channel settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleDisconnect = async () => {
    if (!user) return;
    setDisconnecting(true);
    setError(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/channels/${channelId}/disconnect`, { method: 'POST', token });
      setNotice('Channel disconnected from broadcasts.');
      await loadChannel();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disconnect channel.');
    } finally {
      setDisconnecting(false);
    }
  };

  if (loading && !data) {
    return <div className="h-56 animate-pulse rounded-xl border border-neutral-200 bg-white" />;
  }

  if (!data) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-xs text-red-800">
        {error || 'Channel not found.'}
        <div className="mt-3">
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white"
          >
            Back to Channels
          </button>
        </div>
      </div>
    );
  }

  const c = data.channel;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-600 hover:text-red-600"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to My Channels
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onNavigateBroadcast}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
          >
            <Megaphone className="h-3.5 w-3.5" />
            Broadcast to Channel
          </button>
          {user && (
            <button
              type="button"
              onClick={handleVerify}
              disabled={verifying}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${verifying ? 'animate-spin' : ''}`} />
              Verify Connection
            </button>
          )}
          {data.canManage && c.isActive && (
            <button
              type="button"
              onClick={handleDisconnect}
              disabled={disconnecting}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
            >
              <Unlink className="h-3.5 w-3.5" />
              Disconnect
            </button>
          )}
        </div>
      </div>

      {/* Header Card */}
      <section className="rounded-2xl border border-neutral-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <div className="flex items-center gap-2 text-xs">
              <Radio className="h-4 w-4 text-red-600" />
              <span className="font-bold text-red-600 uppercase">Verified Telegram Channel</span>
              <span className="text-neutral-300">·</span>
              <span className={c.isActive ? 'font-semibold text-emerald-700' : 'font-semibold text-red-700'}>
                {c.isActive ? 'Active' : 'Disconnected'}
              </span>
            </div>
            <h1 className="mt-1 font-display text-2xl font-bold text-neutral-900">{c.title}</h1>
            <p className="mt-0.5 font-mono text-xs text-neutral-500">
              {c.username ? `@${c.username} · ` : ''}
              {c.telegramChatId}
            </p>
            {c.description && <p className="mt-2 max-w-2xl text-xs text-neutral-600">{c.description}</p>}
          </div>

          <div className="grid grid-cols-3 gap-4 border-t border-neutral-100 pt-4 lg:border-t-0 lg:pt-0">
            <div>
              <p className="text-[11px] font-medium text-neutral-500">Subscribers</p>
              <p className="font-display text-2xl font-bold text-neutral-900 tabular-nums">
                {c.memberCount.toLocaleString()}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-neutral-500">Delivered Posts</p>
              <p className="font-display text-2xl font-bold text-emerald-700 tabular-nums">
                {data.stats.sentCount}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-neutral-500">Failed Posts</p>
              <p className="font-display text-2xl font-bold text-red-600 tabular-nums">
                {data.stats.failedCount}
              </p>
            </div>
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          {notice}
        </div>
      )}

      {/* Permissions + Metadata */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-neutral-200 bg-white p-5">
          <h2 className="mb-3 font-display text-base font-bold text-neutral-900">
            Bot Permission Audit
          </h2>
          <div className="divide-y divide-neutral-100 text-xs">
            <div className="flex items-center justify-between py-2.5">
              <span className="font-medium text-neutral-700">Bot Status in Channel</span>
              <span className="font-mono font-bold text-neutral-900 uppercase">{c.botStatus}</span>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <span className="font-medium text-neutral-700">Post Messages Permission</span>
              {c.canPostMessages ? (
                <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" /> Authorized
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                  <XCircle className="h-4 w-4" /> Missing
                </span>
              )}
            </div>
            <div className="flex items-center justify-between py-2.5">
              <span className="font-medium text-neutral-700">Pin Messages Permission</span>
              {c.canPinMessages ? (
                <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" /> Authorized
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 font-semibold text-neutral-500">
                  <XCircle className="h-4 w-4" /> Not granted
                </span>
              )}
            </div>
            <div className="flex items-center justify-between py-2.5">
              <span className="font-medium text-neutral-700">Last Verified</span>
              <span className="font-mono text-neutral-500">
                {c.lastSyncedAt ? new Date(c.lastSyncedAt).toLocaleString() : 'Never'}
              </span>
            </div>
          </div>
        </div>

        <form onSubmit={handleSaveMeta} className="rounded-xl border border-neutral-200 bg-white p-5 space-y-4">
          <h2 className="font-display text-base font-bold text-neutral-900">Channel Classification</h2>
          <fieldset disabled={!data.canManage || saving} className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-700">
                Country Code (ISO 2-letter)
              </label>
              <input
                type="text"
                maxLength={2}
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value.toUpperCase())}
                placeholder="IN"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-sm uppercase focus:border-red-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-700">Category</label>
              <input
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
              />
            </div>
            {data.canManage && (
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? 'Saving…' : 'Save Settings'}
              </button>
            )}
          </fieldset>
        </form>
      </div>

      {/* Recent Deliveries */}
      <div className="rounded-xl border border-neutral-200 bg-white p-5">
        <h2 className="mb-3 font-display text-base font-bold text-neutral-900">
          Recent Channel Broadcast Deliveries
        </h2>
        {data.deliveries.length === 0 ? (
          <p className="text-xs text-neutral-500">No broadcast posts sent to this channel yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 text-[11px] text-neutral-500 uppercase">
                  <th className="py-2 pr-3">Job</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Msg ID</th>
                  <th className="px-3 py-2 text-right">Sent At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 tabular-nums">
                {data.deliveries.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2.5 pr-3 font-semibold text-neutral-900">
                      #{d.jobId} · {d.jobTitle}
                    </td>
                    <td className="px-3 py-2.5 font-mono uppercase">{d.messageType}</td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`font-semibold uppercase ${
                          d.status === 'sent' || d.status === 'dry_run_ok'
                            ? 'text-emerald-700'
                            : d.status === 'failed'
                            ? 'text-red-700'
                            : 'text-neutral-600'
                        }`}
                      >
                        {d.status}
                      </span>
                      {d.errorMessage && (
                        <p className="text-[11px] text-red-600">{d.errorMessage}</p>
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-neutral-600">
                      {d.telegramMessageId ?? '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right text-neutral-500">
                      {d.sentAt ? new Date(d.sentAt).toLocaleString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
