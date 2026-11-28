import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Megaphone,
  Plus,
  Radio,
  RefreshCw,
  Unlink,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type { RegisteredChannelDestination } from '../types/api';

interface MyChannelsPageProps {
  onSelectChannel: (channelId: number) => void;
  onOpenConnectChannel: () => void;
  onNavigateBroadcast: () => void;
  onNavigateAuth: () => void;
}

export const MyChannelsPage: React.FC<MyChannelsPageProps> = ({
  onSelectChannel,
  onOpenConnectChannel,
  onNavigateBroadcast,
  onNavigateAuth,
}) => {
  const { user, getIdToken } = useAuth();
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [channels, setChannels] = useState<RegisteredChannelDestination[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadChannels = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = user ? await getIdToken() : null;
      const effectiveScope = user ? scope : 'all';
      const res = await apiRequest<{ channels: RegisteredChannelDestination[] }>(
        `/api/channels?scope=${effectiveScope}`,
        { token }
      );
      setChannels(res.channels || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load channels.');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken, scope]);

  useEffect(() => {
    loadChannels();
  }, [loadChannels]);

  const handleVerify = async (channelId: number) => {
    if (!user) return;
    setBusyId(channelId);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/channels/${channelId}/verify`, { method: 'POST', token });
      setNotice('Verified channel permissions and subscriber count from Telegram.');
      await loadChannels();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Channel verification failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnect = async (channelId: number) => {
    if (!user) return;
    setBusyId(channelId);
    setError(null);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/channels/${channelId}/disconnect`, { method: 'POST', token });
      setNotice('Channel disconnected.');
      await loadChannels();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disconnect channel.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold tracking-wider text-red-600 uppercase">
            Direct Telegram Channels
          </p>
          <h1 className="font-display text-2xl font-bold text-neutral-900">My Channels</h1>
          <p className="text-xs text-neutral-500">
            Verify bot Post/Pin admin rights on your Telegram channels and manage live channel broadcasts.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {user && (
            <div className="flex rounded-lg border border-neutral-200 bg-white p-1">
              <button
                type="button"
                onClick={() => setScope('mine')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                  scope === 'mine' ? 'bg-red-600 text-white' : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                My Channels
              </button>
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                  scope === 'all' ? 'bg-red-600 text-white' : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                All Verified
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onOpenConnectChannel}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700"
          >
            <Plus className="h-3.5 w-3.5" />
            Direct Add Channel
          </button>
        </div>
      </div>

      {!user && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50/70 px-4 py-3 text-xs text-red-900">
          <span>Sign in to connect channels directly and send verified channel broadcasts.</span>
          <button
            type="button"
            onClick={onNavigateAuth}
            className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-700"
          >
            Sign In
          </button>
        </div>
      )}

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

      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[1, 2].map((i) => (
            <div key={i} className="h-44 animate-pulse rounded-xl border border-neutral-200 bg-white" />
          ))}
        </div>
      ) : channels.length === 0 ? (
        <div className="rounded-xl border border-dashed border-neutral-300 bg-white p-10 text-center">
          <Radio className="mx-auto h-8 w-8 text-neutral-300" />
          <p className="mt-3 text-sm font-semibold text-neutral-900">No channels connected yet</p>
          <p className="mt-1 text-xs text-neutral-500">
            Add the bot as an administrator with Post Messages permission, then click Direct Add Channel.
          </p>
          <button
            type="button"
            onClick={onOpenConnectChannel}
            className="mt-4 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
          >
            Direct Add Channel
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {channels.map((c) => (
            <div
              key={c.id}
              className="flex flex-col justify-between rounded-xl border border-neutral-200 bg-white p-5"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-display text-base font-bold text-neutral-900">
                      {c.title}
                    </p>
                    <p className="mt-0.5 truncate font-mono text-xs text-neutral-500">
                      {c.username ? `@${c.username} · ` : ''}
                      {c.telegramChatId}
                    </p>
                  </div>
                  <span className="shrink-0 font-mono text-xs font-bold text-neutral-900 tabular-nums">
                    {c.memberCount.toLocaleString()} subs
                  </span>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-4 border-t border-neutral-100 pt-3 text-xs">
                  <span className="inline-flex items-center gap-1">
                    {c.canPostMessages ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-red-600" />
                    )}
                    <span className={c.canPostMessages ? 'font-semibold text-emerald-700' : 'text-red-700'}>
                      {c.canPostMessages ? 'Can Post' : 'Cannot Post'}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1 text-neutral-600">
                    {c.canPinMessages ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-neutral-400" />
                    )}
                    <span>{c.canPinMessages ? 'Can Pin' : 'No Pin Perm'}</span>
                  </span>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-neutral-100 pt-3">
                <button
                  type="button"
                  onClick={() => onSelectChannel(c.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Channel Details
                </button>
                <button
                  type="button"
                  onClick={onNavigateBroadcast}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
                >
                  <Megaphone className="h-3.5 w-3.5" />
                  Broadcast
                </button>
                {user && (
                  <button
                    type="button"
                    disabled={busyId === c.id}
                    onClick={() => handleVerify(c.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${busyId === c.id ? 'animate-spin' : ''}`} />
                    Verify
                  </button>
                )}
                {user && c.isActive && (
                  <button
                    type="button"
                    disabled={busyId === c.id}
                    onClick={() => handleDisconnect(c.id)}
                    className="ml-auto inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                  >
                    <Unlink className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
