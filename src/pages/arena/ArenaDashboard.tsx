import React, { useEffect, useState } from 'react';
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
} from 'lucide-react';

interface ArenaProfileData {
  profile: {
    userUid: string;
    displayName: string;
    photoUrl: string | null;
    arenaTier: string;
    xp: number;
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
    totalMessagesEstimated: number;
    favoriteGroup: string;
    peakMonth: string;
    rankPercentile: string;
    badgeCount: number;
  };
}

export function ArenaDashboard() {
  const [data, setData] = useState<ArenaProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [radarGroups, setRadarGroups] = useState<any[]>([]);

  useEffect(() => {
    async function load() {
      try {
        const [resProfile, resRadar] = await Promise.all([
          fetch('/api/arena/profile'),
          fetch('/api/arena/radar'),
        ]);
        const jsonProfile = await resProfile.json();
        const jsonRadar = await resRadar.json();

        if (!resProfile.ok) throw new Error(jsonProfile.error || 'Failed to load arena profile');
        setData(jsonProfile);
        if (jsonRadar.ok) setRadarGroups(jsonRadar.groups || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Error loading Arena dashboard');
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  function navigateTo(path: string) {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-amber-400"></div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="p-8 text-center text-red-400">
        <p>{error || 'Unable to load Arena dashboard.'}</p>
        <button
          onClick={() => window.location.reload()}
          className="mt-4 px-4 py-2 bg-amber-500 text-black font-semibold rounded-lg hover:bg-amber-400 transition"
        >
          Retry
        </button>
      </div>
    );
  }

  const { profile, wrapped2026 } = data;
  const { tierInfo } = profile;

  return (
    <div className="space-y-8 pb-12">
      {/* Top Banner & Hero Profile */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-zinc-900 via-zinc-900/90 to-black border border-amber-500/30 p-6 md:p-8 shadow-2xl">
        <div className="absolute top-0 right-0 -mt-8 -mr-8 w-64 h-64 bg-amber-500/10 rounded-full blur-3xl pointer-events-none"></div>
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
              <div className="flex items-center gap-2">
                <h1 className="text-2xl md:text-3xl font-black text-white tracking-tight">{profile.displayName}</h1>
                <span className="bg-amber-500/20 text-amber-400 text-xs font-semibold px-2.5 py-1 rounded-full border border-amber-500/30">
                  {profile.equippedBadge}
                </span>
              </div>
              <p className="text-zinc-400 text-sm mt-1">
                Season Points: <span className="text-amber-400 font-bold">{profile.seasonPoints} SP</span> | All-Time XP:{' '}
                <span className="text-white font-bold">{profile.xp} XP</span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={() => navigateTo('/arena/public')}
              className="flex items-center gap-2 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded-xl text-sm font-medium transition border border-zinc-700"
            >
              <Share2 className="w-4 h-4 text-amber-400" />
              Public Profile
            </button>
            <button
              onClick={() => navigateTo('/arena/shop')}
              className="flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-400 text-black rounded-xl text-sm font-bold transition shadow-lg shadow-amber-500/20"
            >
              <ShoppingBag className="w-4 h-4" />
              XP Vault & Shop
            </button>
          </div>
        </div>

        {/* Tier Progress Bar */}
        <div className="mt-8 pt-6 border-t border-zinc-800/80">
          <div className="flex justify-between items-center text-sm mb-2">
            <span className="text-zinc-400 font-medium">
              Current Tier: <strong className="text-white">{tierInfo.tier}</strong>
            </span>
            <span className="text-amber-400 font-bold">
              {profile.xp} / {tierInfo.maxXp} XP to {tierInfo.nextTier}
            </span>
          </div>
          <div className="w-full bg-zinc-800 h-3 rounded-full overflow-hidden p-0.5">
            <div
              className="bg-gradient-to-r from-amber-500 to-yellow-300 h-full rounded-full transition-all duration-500 shadow-inner"
              style={{ width: `${Math.min(100, Math.max(5, tierInfo.progressPct))}%` }}
            ></div>
          </div>
        </div>
      </div>

      {/* Quick Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-5 shadow-lg flex items-center justify-between">
          <div>
            <p className="text-zinc-400 text-xs font-semibold uppercase tracking-wider">Active Streak</p>
            <h3 className="text-2xl font-black text-white mt-1">{profile.streak} Days</h3>
            <p className="text-xs text-amber-400 mt-1 font-medium">Personal Best: {profile.bestStreak} Days</p>
          </div>
          <div className="w-12 h-12 rounded-xl bg-amber-500/10 flex items-center justify-center text-amber-400 border border-amber-500/20">
            <Flame className="w-6 h-6 animate-pulse" />
          </div>
        </div>

        <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-5 shadow-lg flex items-center justify-between">
          <div>
            <p className="text-zinc-400 text-xs font-semibold uppercase tracking-wider">Estimated Messages</p>
            <h3 className="text-2xl font-black text-white mt-1">{wrapped2026.totalMessagesEstimated}</h3>
            <p className="text-xs text-emerald-400 mt-1 font-medium">Peak Month: {wrapped2026.peakMonth}</p>
          </div>
          <div className="w-12 h-12 rounded-xl bg-emerald-500/10 flex items-center justify-center text-emerald-400 border border-emerald-500/20">
            <TrendingUp className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-5 shadow-lg flex items-center justify-between">
          <div>
            <p className="text-zinc-400 text-xs font-semibold uppercase tracking-wider">Rank Percentile</p>
            <h3 className="text-2xl font-black text-white mt-1">{wrapped2026.rankPercentile}</h3>
            <p className="text-xs text-indigo-400 mt-1 font-medium">Global Leaderboard</p>
          </div>
          <div className="w-12 h-12 rounded-xl bg-indigo-500/10 flex items-center justify-center text-indigo-400 border border-indigo-500/20">
            <Trophy className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-5 shadow-lg flex items-center justify-between">
          <div>
            <p className="text-zinc-400 text-xs font-semibold uppercase tracking-wider">Badges & Unlocks</p>
            <h3 className="text-2xl font-black text-white mt-1">{wrapped2026.badgeCount} Active</h3>
            <p className="text-xs text-amber-400 mt-1 font-medium">Theme: {profile.equippedTheme}</p>
          </div>
          <div className="w-12 h-12 rounded-xl bg-amber-500/10 flex items-center justify-center text-amber-400 border border-amber-500/20">
            <Award className="w-6 h-6" />
          </div>
        </div>
      </div>

      {/* Main Grid: On Your Radar & Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* On Your Radar */}
        <div className="lg:col-span-2 bg-zinc-900/80 border border-zinc-800 rounded-2xl p-6 shadow-xl space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-amber-400" />
                On Your Radar (Group Activity)
              </h2>
              <p className="text-zinc-400 text-sm">Top tracked Telegram groups and your community standing</p>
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
                  className="bg-zinc-950/60 border border-zinc-800/80 rounded-xl p-4 flex items-center justify-between hover:border-amber-500/30 transition"
                >
                  <div className="flex items-center gap-4">
                    <div className="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-400 font-bold flex items-center justify-center border border-amber-500/20">
                      #{g.rank}
                    </div>
                    <div>
                      <h4 className="font-bold text-white text-base">{g.title}</h4>
                      <p className="text-xs text-zinc-400">
                        {g.memberCount.toLocaleString()} members | Daily Growth: +{g.dailyGrowth}
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="text-amber-400 font-black text-sm">{g.allTimeScore.toLocaleString()} XP</span>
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
            Arena Modules
          </h2>
          <p className="text-zinc-400 text-sm">Explore competitive missions, trophy case, and games.</p>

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
                  <p className="text-xs text-zinc-400">Complete tasks for bonus XP</p>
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
                  <p className="text-xs text-zinc-400">View unlocked milestones</p>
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
                  <h4 className="font-bold text-white text-sm group-hover:text-emerald-400 transition">Arena Arcade & Games</h4>
                  <p className="text-xs text-zinc-400">Play /topgame & hangman for XP</p>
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
                  <h4 className="font-bold text-white text-sm group-hover:text-indigo-400 transition">Gemini AI Recap</h4>
                  <p className="text-xs text-zinc-400">AI-generated season briefing</p>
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
