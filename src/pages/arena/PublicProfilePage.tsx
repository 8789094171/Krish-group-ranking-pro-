import React, { useEffect, useState } from 'react';
import { Share2, Flame, Award, ArrowLeft, Check, Download, Coins } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { apiRequest } from '../../lib/api';

interface ProfileData {
  displayName: string;
  photoUrl: string | null;
  arenaTier: string;
  xp: number;
  coins: number;
  streak: number;
  telegramUserId: string | null;
  globalRank: number | null;
  equippedBadge: string;
  equippedTheme: string;
}

export function PublicProfilePage() {
  const { user, loading: authLoading, getIdToken } = useAuth();
  const [data, setData] = useState<ProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    async function load() {
      if (authLoading) return;
      if (!user) {
        setLoading(false);
        return;
      }
      try {
        const token = await getIdToken();
        const json = await apiRequest<{ ok: boolean; profile: ProfileData }>('/api/arena/profile', { token });
        if (json.profile) {
          setData(json.profile);
        }
      } catch (err) {
        console.error('Failed to load profile for public card:', err);
      } finally {
        setLoading(false);
      }
    }
    void load();
  }, [user, authLoading, getIdToken]);

  function navigateTo(path: string) {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  function handleCopyShareLink() {
    const url = data?.telegramUserId
      ? `${window.location.origin}/users/${encodeURIComponent(data.telegramUserId)}`
      : window.location.href;
    navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  if (authLoading || loading) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-amber-400"></div>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-2xl mx-auto pb-12">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          onClick={() => navigateTo('/arena')}
          className="flex items-center gap-2 text-zinc-400 hover:text-white text-sm font-medium transition"
        >
          <ArrowLeft className="w-4 h-4" /> Back to Arena
        </button>
        <div className="flex items-center gap-2">
          {data?.telegramUserId && (
            <>
              <a
                href={`/api/live/users/${encodeURIComponent(data.telegramUserId)}/card.png`}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1.5 px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 text-white font-semibold text-xs rounded-xl border border-zinc-700"
              >
                <Download className="w-3.5 h-3.5 text-sky-400" />
                Profile PNG
              </a>
              <a
                href={`/api/live/wrapped-2026/card.png?mode=user&telegramUserId=${encodeURIComponent(data.telegramUserId)}`}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1.5 px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 text-white font-semibold text-xs rounded-xl border border-zinc-700"
              >
                <Download className="w-3.5 h-3.5 text-amber-400" />
                1080×1920 Wrapped
              </a>
            </>
          )}
          <button
            onClick={handleCopyShareLink}
            className="flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-400 text-black font-bold text-xs rounded-xl transition shadow-lg shadow-amber-500/20"
          >
            {copied ? <Check className="w-4 h-4" /> : <Share2 className="w-4 h-4" />}
            {copied ? 'Link Copied!' : 'Share Profile'}
          </button>
        </div>
      </div>

      {/* Shareable Story Card / Profile Badge */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-zinc-900 via-zinc-950 to-black border-2 border-amber-500/40 p-8 shadow-2xl text-center space-y-6">
        <div className="inline-block relative">
          <div className="w-24 h-24 rounded-3xl bg-gradient-to-br from-amber-400 to-amber-600 p-1 shadow-2xl mx-auto">
            <div className="w-full h-full bg-zinc-950 rounded-[22px] flex items-center justify-center overflow-hidden">
              {data?.photoUrl ? (
                <img src={data.photoUrl} alt={data.displayName} className="w-full h-full object-cover" />
              ) : (
                <span className="text-3xl font-black text-amber-400">
                  {data?.displayName?.slice(0, 2).toUpperCase() || 'KP'}
                </span>
              )}
            </div>
          </div>
          <span className="absolute -bottom-2 left-1/2 -translate-x-1/2 bg-amber-500 text-black font-black text-xs px-3 py-0.5 rounded-full shadow">
            {data?.arenaTier || 'Bronze'}
          </span>
        </div>

        <div className="space-y-1">
          <h1 className="text-2xl md:text-3xl font-black text-white">{data?.displayName || 'Krish Competitor'}</h1>
          {data?.globalRank && (
            <p className="text-xs font-mono font-bold text-sky-400">Global Rank #{data.globalRank}</p>
          )}
          <p className="text-amber-400 font-semibold text-sm inline-flex items-center gap-1.5 bg-amber-500/10 px-3 py-1 rounded-md border border-amber-500/20">
            <Award className="w-4 h-4" /> {data?.equippedBadge || 'First Spark'}
          </p>
        </div>

        <div className="grid grid-cols-3 gap-3 pt-4 border-t border-zinc-800 tabular-nums">
          <div className="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-4">
            <p className="text-zinc-400 text-xs font-semibold uppercase">Total XP</p>
            <p className="text-xl font-black text-white mt-1">{(data?.xp || 0).toLocaleString()}</p>
          </div>
          <div className="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-4">
            <p className="text-zinc-400 text-xs font-semibold uppercase">Coins</p>
            <p className="text-xl font-black text-emerald-400 mt-1 flex items-center justify-center gap-1">
              <Coins className="w-4 h-4" /> {(data?.coins || 0).toLocaleString()}
            </p>
          </div>
          <div className="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-4">
            <p className="text-zinc-400 text-xs font-semibold uppercase">Streak</p>
            <p className="text-xl font-black text-amber-400 mt-1 flex items-center justify-center gap-1">
              <Flame className="w-4 h-4 text-amber-400" /> {data?.streak || 0}d
            </p>
          </div>
        </div>

        <div className="pt-2 text-xs text-zinc-500 font-medium">
          KRISH GROUP RANKING PRO · Verified Telegram Competitor Card
        </div>
      </div>
    </div>
  );
}
