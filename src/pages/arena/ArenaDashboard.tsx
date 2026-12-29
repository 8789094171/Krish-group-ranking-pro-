import React, { useCallback, useEffect, useState } from 'react';
import {
  Trophy,
  Flame,
  Zap,
  Target,
  ShoppingBag,
  Gamepad2,
  Sparkles,
  Share2,
  Award,
  ChevronRight,
  TrendingUp,
  Shield,
  Calendar,
  Download,
  LogIn,
  Swords,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { apiRequest } from '../../lib/api';

interface ArenaProfileData {
  profile: {
    userUid: string;
    displayName: string;
    photoUrl: string | null;
    arenaTier: string;
    xp: number;
    coins: number;
    telegramUserId: string | null;
    globalRank: number | null;
    streakFreezes: number;
    seasonPoints: number;
    streak: number;
    bestStreak: number;
    equippedBadge: string;
    equippedTheme: string;
    tierInfo: {
      tier: string;
      nextTier: string;
      minXp: number;
      maxXp: number;
      progressPct: number;
    };
  };
  wrapped2026: {
    totalMessagesRecorded: number;
    favoriteGroup: string;
    favoriteGroupId: number | null;
    peakMonth: string;
    rankPercentile: string;
    badgeCount: number;
  };
}

interface RivalEntry {
  rank: number;
  id: string;
  displayName: string;
  username: string | null;
  xp: number;
  level: number;
  isSelf: boolean;
  xpGap: number;
}

interface SeasonEntry {
  id: number;
  seasonNumber: number;
  title: string;
  status: string;
  startedAt: string;
  endedAt: string | null;
}

export function ArenaDashboard() {
  const { user, loading: authLoading, getIdToken } = useAuth();
  const { t } = useLanguage();
  const [data, setData] = useState<ArenaProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [radarGroups, setRadarGroups] = useState<any[]>([]);
  const [rivals, setRivals] = useState<RivalEntry[]>([]);
  const [rivalsSource, setRivalsSource] = useState('');
  const [seasons, setSeasons] = useState<SeasonEntry[]>([]);
  const [streakBusy, setStreakBusy] = useState<'buy' | 'rescue' | null>(null);

  const loadArena = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const seasonsRes = await apiRequest<{ ok: boolean; seasons: SeasonEntry[] }>('/api/arena/seasons').catch(
        () => ({ ok: false, seasons: [] })
      );
      setSeasons(seasonsRes.seasons || []);

      if (!user) {
        setData(null);
        setLoading(false);
        return;
      }

      const token = await getIdToken();
      const [jsonProfile, jsonRadar, jsonRivals] = await Promise.all([
        apiRequest<ArenaProfileData>('/api/arena/profile', { token }),
        apiRequest<{ ok: boolean; groups: any[] }>('/api/arena/radar', { token }),
        apiRequest<{ ok: boolean; source: string; rivals: RivalEntry[] }>('/api/arena/rivals', { token }).catch(
          () => ({ ok: false, source: '', rivals: [] })
        ),
      ]);

      setData(jsonProfile);
      setRadarGroups(jsonRadar.groups || []);
      setRivals(jsonRivals.rivals || []);
      setRivalsSource(jsonRivals.source || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error loading Arena dashboard');
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    if (!authLoading) {
      void loadArena();
    }
  }, [authLoading, loadArena]);

  function navigateTo(path: string) {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  async function handleStreakAction(action: 'buy' | 'rescue') {
    if (!user) return;
    setStreakBusy(action);
    setError('');
    setNotice('');
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ ok: boolean; streakFreezes: number; coins?: number; restoredStreak?: number }>(
        '/api/arena/streak-freeze',
        { method: 'POST', token, body: { action } }
      );
      setNotice(
        action === 'buy'
          ? `Purchased Streak Freeze shield! Active shields: ${res.streakFreezes}`
          : `Streak rescued! Active shields remaining: ${res.streakFreezes}`
      );
      await loadArena();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Streak action failed');
    } finally {
      setStreakBusy(null);
    }
  }

  if (authLoading || loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-amber-400"></div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-lg mx-auto my-8 rounded-2xl bg-zinc-900/90 border border-amber-500/30 p-8 text-center space-y-4">
        <Trophy className="w-12 h-12 text-amber-400 mx-auto" />
        <h1 className="text-2xl font-black text-white">{t('KRISH Arena & Rewards', 'कृष एरिना और रिवॉर्ड्स')}</h1>
        <p className="text-sm text-zinc-400">
          {t(
            'Sign in to track daily missions, XP tiers, live rivals ±2 ranks, streak shields, and download your 1080×1920 Wrapped 2026 card.',
            'दैनिक मिशन, XP टियर, लाइव प्रतिद्वंद्वी, स्ट्रीक शील्ड और Wrapped 2026 कार्ड के लिए साइन इन करें।'
          )}
        </p>
        <button
          onClick={() => navigateTo('/login')}
          className="inline-flex items-center gap-2 px-5 py-2.5 bg-amber-500 hover:bg-amber-400 text-black font-bold rounded-xl text-sm transition"
        >
          <LogIn className="w-4 h-4" />
          {t('Sign In to Enter Arena', 'साइन इन करें')}
        </button>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="p-8 text-center text-red-400 space-y-3">
        <p>{error || 'Unable to load Arena dashboard.'}</p>
        <button
          onClick={() => loadArena()}
          className="px-4 py-2 bg-amber-500 text-black font-semibold rounded-lg hover:bg-amber-400 transition"
        >
          Retry
        </button>
      </div>
    );
  }

  const { profile, wrapped2026 } = data;
  const { tierInfo } = profile;
  const activeSeason = seasons.find((s) => s.status === 'active') || seasons[0] || null;
  const wrappedPngUrl = profile.telegramUserId
    ? `/api/live/wrapped-2026/card.png?mode=user&telegramUserId=${encodeURIComponent(profile.telegramUserId)}`
    : wrapped2026.favoriteGroupId
      ? `/api/live/wrapped-2026/card.png?mode=group&groupId=${wrapped2026.favoriteGroupId}`
      : '/api/live/wrapped-2026/card.png?mode=group';

  return (
    <div className="space-y-8 pb-12">
      {/* Top Banner & Hero Profile */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-zinc-900 via-zinc-900/90 to-black border border-amber-500/30 p-6 md:p-8 shadow-2xl">
        <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="flex items-center gap-5">
            <div className="relative">
              <div className="w-20 h-20 rounded-2xl bg-gradient-to-br from-amber-400 to-amber-600 p-0.5 shadow-xl">
                <div className="w-full h-full bg-zinc-950 rounded-[14px] flex items-center justify-center overflow-hidden">
                  {profile.photoUrl ? (
                    <img src={profile.photoUrl} alt={profile.displayName} className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-2xl font-black text-amber-400">
                      {profile.displayName.slice(0, 2).toUpperCase()}
                    </span>
                  )}
                </div>
              </div>
              <div className="absolute -bottom-2 -right-2 bg-amber-500 text-black text-xs font-bold px-2 py-0.5 rounded-full shadow">
                {profile.arenaTier}
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl md:text-3xl font-black text-white tracking-tight">{profile.displayName}</h1>
                <span className="bg-amber-500/15 text-amber-300 text-xs font-semibold px-2.5 py-0.5 rounded-md border border-amber-500/30">
                  {profile.equippedBadge}
                </span>
              </div>
              <p className="text-zinc-400 text-sm mt-1 tabular-nums">
                {t('Season Points', 'सीज़न पॉइंट्स')}: <span className="text-amber-400 font-bold">{profile.seasonPoints.toLocaleString()} SP</span> · XP:{' '}
                <span className="text-white font-bold">{profile.xp.toLocaleString()} XP</span> · Coins:{' '}
                <span className="text-emerald-400 font-bold">{profile.coins.toLocaleString()}</span>
              </p>
              {!profile.telegramUserId && (
                <p className="text-xs text-amber-300/90 mt-1">
                  Link your Telegram ID in Account Settings to sync live Telegram group XP, Coins, and Streak Shields.
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <a
              href={wrappedPngUrl}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded-xl text-xs font-semibold transition border border-zinc-700"
            >
              <Download className="w-4 h-4 text-sky-400" />
              {t('Wrapped 2026 PNG', 'Wrapped 2026 PNG')}
            </a>
            <button
              onClick={() => navigateTo('/arena/public')}
              className="flex items-center gap-2 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded-xl text-xs font-semibold transition border border-zinc-700"
            >
              <Share2 className="w-4 h-4 text-amber-400" />
              {t('Shareable Card', 'शेयर कार्ड')}
            </button>
            <button
              onClick={() => navigateTo('/arena/shop')}
              className="flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-400 text-black rounded-xl text-xs font-bold transition shadow-lg shadow-amber-500/20"
            >
              <ShoppingBag className="w-4 h-4" />
              {t('XP Vault & Shop', 'XP शॉप')}
            </button>
          </div>
        </div>

        {/* Tier Progress Bar */}
        <div className="mt-7 pt-5 border-t border-zinc-800/80">
          <div className="flex justify-between items-center text-sm mb-2 tabular-nums">
            <span className="text-zinc-400 font-medium">
              {t('Current Tier', 'वर्तमान टियर')}: <strong className="text-white">{tierInfo.tier}</strong>
            </span>
            <span className="text-amber-400 font-bold">
              {profile.xp.toLocaleString()} / {tierInfo.maxXp.toLocaleString()} XP → {tierInfo.nextTier}
            </span>
          </div>
          <div className="w-full bg-zinc-800 h-3 rounded-full overflow-hidden p-0.5">
            <div
              className="bg-gradient-to-r from-amber-500 to-yellow-300 h-full rounded-full transition-all duration-500"
              style={{ width: `${Math.min(100, Math.max(5, tierInfo.progressPct))}%` }}
            ></div>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3.5 bg-red-950/40 border border-red-500/40 rounded-xl text-red-300 text-xs">{error}</div>
      )}
      {notice && (
        <div className="p-3.5 bg-emerald-950/40 border border-emerald-500/40 rounded-xl text-emerald-300 text-xs">{notice}</div>
      )}

      {/* Quick Stat Cards + Streak Protection */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 tabular-nums">
        <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-5 shadow-lg space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-zinc-400 text-xs font-semibold uppercase tracking-wider">{t('Active Streak', 'सक्रिय स्ट्रीक')}</p>
              <h3 className="text-2xl font-black text-white mt-1">{profile.streak} Days</h3>
              <p className="text-xs text-amber-400 mt-0.5 font-medium">
                Best: {profile.bestStreak}d · Shields: {profile.streakFreezes}
              </p>
            </div>
            <div className="w-11 h-11 rounded-xl bg-amber-500/10 flex items-center justify-center text-amber-400 border border-amber-500/20">
              <Flame className="w-6 h-6" />
            </div>
          </div>
          {profile.telegramUserId && (
            <div className="flex gap-2 pt-1">
              <button
                onClick={() => handleStreakAction('buy')}
                disabled={streakBusy !== null}
                className="flex-1 py-1.5 px-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-[11px] font-semibold text-amber-300 border border-zinc-700 flex items-center justify-center gap-1 disabled:opacity-50"
              >
                <Shield className="w-3 h-3" /> Buy Shield
              </button>
              <button
                onClick={() => handleStreakAction('rescue')}
                disabled={streakBusy !== null || profile.streakFreezes <= 0}
                className="flex-1 py-1.5 px-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-[11px] font-semibold text-amber-200 border border-amber-500/30 disabled:opacity-40"
              >
                Rescue
              </button>
            </div>
          )}
        </div>

        <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-5 shadow-lg flex items-center justify-between">
          <div>
            <p className="text-zinc-400 text-xs font-semibold uppercase tracking-wider">{t('Recorded Messages', 'रिकॉर्डेड संदेश')}</p>
            <h3 className="text-2xl font-black text-white mt-1">{wrapped2026.totalMessagesRecorded.toLocaleString()}</h3>
            <p className="text-xs text-emerald-400 mt-1 font-medium">Peak: {wrapped2026.peakMonth}</p>
          </div>
          <div className="w-11 h-11 rounded-xl bg-emerald-500/10 flex items-center justify-center text-emerald-400 border border-emerald-500/20">
            <TrendingUp className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-5 shadow-lg flex items-center justify-between">
          <div>
            <p className="text-zinc-400 text-xs font-semibold uppercase tracking-wider">{t('Rank Standing', 'रैंक स्थिति')}</p>
            <h3 className="text-2xl font-black text-white mt-1">
              {profile.globalRank ? `#${profile.globalRank}` : wrapped2026.rankPercentile}
            </h3>
            <p className="text-xs text-indigo-400 mt-1 font-medium">{wrapped2026.rankPercentile} Global</p>
          </div>
          <div className="w-11 h-11 rounded-xl bg-indigo-500/10 flex items-center justify-center text-indigo-400 border border-indigo-500/20">
            <Trophy className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-5 shadow-lg flex items-center justify-between">
          <div>
            <p className="text-zinc-400 text-xs font-semibold uppercase tracking-wider">{t('Badges & Season', 'बैज और सीज़न')}</p>
            <h3 className="text-2xl font-black text-white mt-1">{wrapped2026.badgeCount} Unlocked</h3>
            <p className="text-xs text-amber-400 mt-1 font-medium">
              {activeSeason ? `S${activeSeason.seasonNumber}: ${activeSeason.title}` : profile.equippedTheme}
            </p>
          </div>
          <div className="w-11 h-11 rounded-xl bg-amber-500/10 flex items-center justify-center text-amber-400 border border-amber-500/20">
            <Award className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* Live Rivals + Active Season Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-6 shadow-xl space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <Swords className="w-5 h-5 text-amber-400" />
              {t('Live Rivals (±2 Ranks)', 'लाइव प्रतिद्वंद्वी (±2 रैंक)')}
            </h2>
            <span className="text-[11px] font-mono text-zinc-400">
              {rivalsSource === 'telegram_global' ? 'Telegram Global' : 'Arena Network'}
            </span>
          </div>
          {rivals.length === 0 ? (
            <p className="text-xs text-zinc-500 py-4">No nearby rivals ranked yet.</p>
          ) : (
            <div className="space-y-2 tabular-nums">
              {rivals.map((r) => (
                <div
                  key={`${r.rank}-${r.id}`}
                  className={`flex items-center justify-between p-3 rounded-xl border text-xs ${
                    r.isSelf
                      ? 'bg-amber-500/10 border-amber-500/40 text-white'
                      : 'bg-zinc-950/60 border-zinc-800/80 text-zinc-300'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono font-bold text-amber-400 w-9">#{r.rank}</span>
                    <div className="min-w-0">
                      <p className="font-bold truncate">
                        {r.displayName} {r.isSelf ? '(You)' : ''}
                      </p>
                      <p className="text-[11px] text-zinc-500">Lv.{r.level}</p>
                    </div>
                  </div>
                  <div className="text-right font-mono shrink-0">
                    <p className="font-bold text-white">{r.xp.toLocaleString()} XP</p>
                    {!r.isSelf && (
                      <p className={`text-[10px] ${r.xpGap > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                        {r.xpGap > 0 ? `+${r.xpGap.toLocaleString()} ahead` : `${Math.abs(r.xpGap).toLocaleString()} behind`}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-6 shadow-xl space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <Calendar className="w-5 h-5 text-sky-400" />
              {t('Competitive Seasons', 'प्रतियोगी सीज़न')}
            </h2>
            <span className="text-[11px] font-mono text-zinc-400">{seasons.length} Total</span>
          </div>
          {seasons.length === 0 ? (
            <p className="text-xs text-zinc-500 py-4">No competitive seasons logged yet.</p>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {seasons.slice(0, 6).map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between p-3 rounded-xl bg-zinc-950/60 border border-zinc-800/80 text-xs"
                >
                  <div>
                    <p className="font-bold text-white">
                      Season #{s.seasonNumber} · {s.title}
                    </p>
                    <p className="text-[11px] text-zinc-500">
                      Started {new Date(s.startedAt).toLocaleDateString()}
                      {s.endedAt ? ` · Ended ${new Date(s.endedAt).toLocaleDateString()}` : ''}
                    </p>
                  </div>
                  <span
                    className={`font-mono text-[10px] font-bold uppercase px-2 py-0.5 rounded ${
                      s.status === 'active'
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : 'bg-zinc-800 text-zinc-400'
                    }`}
                  >
                    {s.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Main Grid: On Your Radar & Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-zinc-900/80 border border-zinc-800 rounded-2xl p-6 shadow-xl space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-amber-400" />
                {t('On Your Radar (Group Activity)', 'रडार पर (ग्रुप गतिविधि)')}
              </h2>
              <p className="text-zinc-400 text-sm">Top tracked Telegram groups and verified community standing</p>
            </div>
            <button
              onClick={() => navigateTo('/leaderboard')}
              className="text-xs font-bold text-amber-400 hover:text-amber-300 flex items-center gap-1 transition"
            >
              All Groups <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-3">
            {radarGroups.length === 0 ? (
              <p className="text-zinc-500 text-sm py-6 text-center">No active groups found on your radar yet.</p>
            ) : (
              radarGroups.slice(0, 5).map((g) => (
                <div
                  key={g.id}
                  onClick={() => navigateTo(`/groups/${g.id}`)}
                  className="cursor-pointer bg-zinc-950/60 border border-zinc-800/80 rounded-xl p-4 flex items-center justify-between hover:border-amber-500/30 transition tabular-nums"
                >
                  <div className="flex items-center gap-4">
                    <div className="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-400 font-bold flex items-center justify-center border border-amber-500/20">
                      #{g.rank}
                    </div>
                    <div>
                      <h4 className="font-bold text-white text-base">{g.title}</h4>
                      <p className="text-xs text-zinc-400">
                        {Number(g.memberCount).toLocaleString()} members · Growth: {g.dailyGrowth >= 0 ? `+${g.dailyGrowth}` : g.dailyGrowth}
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="text-amber-400 font-black text-sm">{Number(g.allTimeScore).toLocaleString()} Score</span>
                    {g.isAdmin && (
                      <span className="block text-[10px] text-emerald-400 font-bold uppercase tracking-wider">Admin</span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Arena Navigation & Quick Links */}
        <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-6 shadow-xl space-y-4">
          <h2 className="text-xl font-bold text-white flex items-center gap-2">
            <Zap className="w-5 h-5 text-amber-400" />
            {t('Arena Modules', 'एरिना मॉड्यूल')}
          </h2>
          <p className="text-zinc-400 text-sm">Explore competitive missions, trophy case, and bot challenges.</p>

          <div className="space-y-3 pt-2">
            <button
              onClick={() => navigateTo('/arena/missions')}
              className="w-full flex items-center justify-between p-3.5 bg-zinc-950/60 hover:bg-zinc-800/60 border border-zinc-800 rounded-xl transition group text-left"
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-amber-500/10 text-amber-400 flex items-center justify-center">
                  <Target className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="font-bold text-white text-sm group-hover:text-amber-400 transition">Daily & Weekly Missions</h4>
                  <p className="text-xs text-zinc-400">Complete tasks for XP & Coins</p>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-zinc-500 group-hover:text-amber-400 transition" />
            </button>

            <button
              onClick={() => navigateTo('/arena/trophies')}
              className="w-full flex items-center justify-between p-3.5 bg-zinc-950/60 hover:bg-zinc-800/60 border border-zinc-800 rounded-xl transition group text-left"
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-yellow-500/10 text-yellow-400 flex items-center justify-center">
                  <Trophy className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="font-bold text-white text-sm group-hover:text-yellow-400 transition">Trophy Case</h4>
                  <p className="text-xs text-zinc-400">View unlocked achievement badges</p>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-zinc-500 group-hover:text-yellow-400 transition" />
            </button>

            <button
              onClick={() => navigateTo('/arena/games')}
              className="w-full flex items-center justify-between p-3.5 bg-zinc-950/60 hover:bg-zinc-800/60 border border-zinc-800 rounded-xl transition group text-left"
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-emerald-500/10 text-emerald-400 flex items-center justify-center">
                  <Gamepad2 className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="font-bold text-white text-sm group-hover:text-emerald-400 transition">Arena Arcade & Bot Games</h4>
                  <p className="text-xs text-zinc-400">Play /topgame & Hangman for XP</p>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-zinc-500 group-hover:text-emerald-400 transition" />
            </button>

            <button
              onClick={() => navigateTo('/arena/recap')}
              className="w-full flex items-center justify-between p-3.5 bg-zinc-950/60 hover:bg-zinc-800/60 border border-zinc-800 rounded-xl transition group text-left"
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-indigo-500/10 text-indigo-400 flex items-center justify-center">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="font-bold text-white text-sm group-hover:text-indigo-400 transition">AI Season Recap</h4>
                  <p className="text-xs text-zinc-400">Verified ranking intelligence</p>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-zinc-500 group-hover:text-indigo-400 transition" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
