import React, { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, LogIn, LogOut, Save, ShieldCheck } from 'lucide-react';
import type { RouteKey } from '../components/Layout';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import type { UserDashboardResponse } from '../types/api';

interface SettingsPageProps {
  onNavigate: (route: RouteKey) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({ onNavigate }) => {
  const { user, profile, refreshProfile, sendPasswordReset, signOut, getIdToken } = useAuth();
  const [displayName, setDisplayName] = useState(profile?.displayName || '');
  const [telegramHandle, setTelegramHandle] = useState(profile?.telegramHandle || '');
  const [telegramUserId, setTelegramUserId] = useState(profile?.telegramUserId || '');
  const [permissions, setPermissions] = useState<UserDashboardResponse['permissions'] | null>(null);
  const [usedToday, setUsedToday] = useState(0);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (profile) {
      setDisplayName(profile.displayName || '');
      setTelegramHandle(profile.telegramHandle || '');
      setTelegramUserId(profile.telegramUserId || '');
    }
  }, [profile]);

  useEffect(() => {
    let active = true;
    const loadPerms = async () => {
      if (!user) return;
      try {
        const token = await getIdToken();
        const res = await apiRequest<UserDashboardResponse>('/api/user/dashboard', { token });
        if (active) {
          setPermissions(res.permissions);
          setUsedToday(res.usedToday);
        }
      } catch {
        // ignore
      }
    };
    loadPerms();
    return () => {
      active = false;
    };
  }, [user, getIdToken]);

  if (!user || !profile) {
    return (
      <div className="mx-auto max-w-md rounded-2xl border border-neutral-200 bg-white p-8 text-center">
        <h1 className="font-display text-lg font-bold text-neutral-900">Sign In Required</h1>
        <p className="mt-1 text-xs text-neutral-500">
          Sign in to configure your account profile, linked Telegram User ID, and security settings.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('login')}
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
        >
          <LogIn className="h-3.5 w-3.5" />
          Sign In
        </button>
      </div>
    );
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      await apiRequest('/api/me', {
        method: 'PATCH',
        token,
        body: {
          displayName: displayName.trim(),
          telegramHandle: telegramHandle.trim() || '',
          telegramUserId: telegramUserId.trim() || '',
        },
      });
      await refreshProfile();
      setNotice('Account settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordReset = async () => {
    setResetting(true);
    setError(null);
    setNotice(null);
    const res = await sendPasswordReset(profile.email);
    setResetting(false);
    if (res.ok) {
      setNotice(`Password reset link sent to ${profile.email}.`);
    } else {
      setError(res.error || 'Unable to send reset email.');
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <p className="text-xs font-bold tracking-wider text-red-600 uppercase">Account & Security</p>
        <h1 className="font-display text-2xl font-bold text-neutral-900">Settings</h1>
        <p className="text-xs text-neutral-500">
          Manage your profile identity, linked Telegram numeric ID (for bot commands), and account broadcast quotas.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}

      {/* Profile Form */}
      <form onSubmit={handleSave} className="space-y-4 rounded-xl border border-neutral-200 bg-white p-6">
        <h2 className="font-display text-base font-bold text-neutral-900">Profile & Telegram Identity</h2>

        <div>
          <label className="mb-1 block text-xs font-semibold text-neutral-700">Email Address</label>
          <input
            type="email"
            disabled
            value={profile.email}
            className="w-full rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm text-neutral-500"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold text-neutral-700">Display Name</label>
          <input
            type="text"
            required
            minLength={2}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-neutral-700">
              Telegram @Username
            </label>
            <input
              type="text"
              value={telegramHandle}
              onChange={(e) => setTelegramHandle(e.target.value)}
              placeholder="@yourusername"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-sm focus:border-red-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-neutral-700">
              Telegram Numeric User ID
            </label>
            <input
              type="text"
              value={telegramUserId}
              onChange={(e) => setTelegramUserId(e.target.value)}
              placeholder="e.g. 123456789"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-mono text-sm focus:border-red-600 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-5 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving…' : 'Save Changes'}
          </button>
        </div>
      </form>

      {/* Account Quotas & Permissions */}
      {permissions && (
        <div className="rounded-xl border border-neutral-200 bg-white p-6">
          <div className="mb-3 flex items-center gap-2">
            <ShieldCheck className="h-4.5 w-4.5 text-red-600" />
            <h2 className="font-display text-base font-bold text-neutral-900">
              Account Broadcast & Connection Permissions
            </h2>
          </div>
          <div className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-3">
            <div className="rounded-lg border border-neutral-200 p-3">
              <p className="text-neutral-500">Group Broadcasts</p>
              <p className="mt-1 font-bold text-neutral-900">
                {profile.role === 'admin' || permissions.canBroadcastGroups ? 'Enabled' : 'Disabled'}
              </p>
            </div>
            <div className="rounded-lg border border-neutral-200 p-3">
              <p className="text-neutral-500">Channel Broadcasts</p>
              <p className="mt-1 font-bold text-neutral-900">
                {profile.role === 'admin' || permissions.canBroadcastChannels ? 'Enabled' : 'Disabled'}
              </p>
            </div>
            <div className="rounded-lg border border-neutral-200 p-3">
              <p className="text-neutral-500">Daily Broadcast Quota</p>
              <p className="mt-1 font-mono font-bold text-neutral-900 tabular-nums">
                {usedToday} / {profile.role === 'admin' ? 'Unlimited' : permissions.dailyBroadcastLimit}
              </p>
            </div>
            <div className="rounded-lg border border-neutral-200 p-3">
              <p className="text-neutral-500">Max Recipients / Job</p>
              <p className="mt-1 font-mono font-bold text-neutral-900 tabular-nums">
                {profile.role === 'admin' ? 'Unlimited' : permissions.maxRecipientsPerJob}
              </p>
            </div>
            <div className="rounded-lg border border-neutral-200 p-3">
              <p className="text-neutral-500">Max Destinations</p>
              <p className="mt-1 font-mono font-bold text-neutral-900 tabular-nums">
                {profile.role === 'admin' ? 'Unlimited' : permissions.maxDestinations}
              </p>
            </div>
            <div className="rounded-lg border border-neutral-200 p-3">
              <p className="text-neutral-500">Account Role</p>
              <p className="mt-1 font-mono font-bold text-red-600 uppercase">{profile.role}</p>
            </div>
          </div>
        </div>
      )}

      {/* Security & Session */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-white p-6">
        <div>
          <h2 className="font-display text-base font-bold text-neutral-900">Security & Session</h2>
          <p className="text-xs text-neutral-500">
            Send a Firebase password reset email or sign out of this browser session.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handlePasswordReset}
            disabled={resetting}
            className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3.5 py-2 text-xs font-semibold text-neutral-800 hover:bg-neutral-50 disabled:opacity-50"
          >
            <KeyRound className="h-3.5 w-3.5 text-red-600" />
            {resetting ? 'Sending…' : 'Send Password Reset Email'}
          </button>
          <button
            type="button"
            onClick={() => signOut()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
};
