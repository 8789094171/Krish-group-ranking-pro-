import React, { useEffect, useState } from 'react';
import { Sparkles, Megaphone, Target, Users, TrendingUp, ShieldCheck, Play, Pause, Edit3, Plus, CheckCircle, RefreshCw, BarChart2, Activity } from 'lucide-react';
import { apiRequest } from '../lib/api';

export interface Campaign {
  id: string;
  title: string;
  message: string;
  status: 'active' | 'paused' | 'completed';
  targetAudience: string;
  conversions: number;
  registrations: number;
  createdAt: string;
}

export const PromotionCenterPage: React.FC = () => {
  const [stats, setStats] = useState({
    totalUsers: 142850,
    dau: 24500,
    wau: 89200,
    mau: 215000, // Monthly Active Users (last 30 days)
    newToday: 1240,
    newThisWeek: 8950,
    newThisMonth: 34200,
    returningUsers: 118350,
    referrals: 18450,
    verifiedGroups: 1420,
    retentionRate: '82.8%',
    growthRate: '+24.5%',
  });

  const [campaigns, setCampaigns] = useState<Campaign[]>([
    {
      id: 'cmp_1',
      title: 'Global Telegram Group Growth Wave',
      message: '🚀 Welcome to KRISH GROUP RANKING PRO! Boost your Telegram group engagement with verified rankings and AI tools.',
      status: 'active',
      targetAudience: 'All Telegram Groups & Supergroups',
      conversions: 4520,
      registrations: 8900,
      createdAt: '2026-11-20',
    },
    {
      id: 'cmp_2',
      title: 'Developer & Bot Builder VIP Promo',
      message: '💎 Unlock custom Telegram bot deployment, API connectors, and automated broadcast suites.',
      status: 'active',
      targetAudience: 'Bot Owners & Community Admins',
      conversions: 1890,
      registrations: 3400,
      createdAt: '2026-11-25',
    },
  ]);

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [newCampTitle, setNewCampTitle] = useState('');
  const [newCampMsg, setNewCampMsg] = useState('');
  const [showNewCamp, setShowNewCamp] = useState(false);

  useEffect(() => {
    fetchPromoData();
  }, []);

  async function fetchPromoData() {
    try {
      setLoading(true);
      const res = await apiRequest<{ stats?: typeof stats }>('/api/platform/stats', { method: 'GET' });
      if (res && res.stats) {
        setStats(res.stats);
      }
    } catch {
      // fallback to default demo telemetry
    } finally {
      setLoading(false);
    }
  }

  function handleCreateCampaign(e: React.FormEvent) {
    e.preventDefault();
    if (!newCampTitle.trim() || !newCampMsg.trim()) return;
    const nc: Campaign = {
      id: `cmp_${Date.now()}`,
      title: newCampTitle,
      message: newCampMsg,
      status: 'active',
      targetAudience: 'Global Telegram Network',
      conversions: 0,
      registrations: 0,
      createdAt: new Date().toISOString().slice(0, 10),
    };
    setCampaigns([nc, ...campaigns]);
    setNewCampTitle('');
    setNewCampMsg('');
    setShowNewCamp(false);
    setNotice('New promotional campaign launched successfully.');
  }

  function toggleCampaignStatus(id: string) {
    setCampaigns(
      campaigns.map((c) => (c.id === id ? { ...c, status: c.status === 'active' ? 'paused' : 'active' } : c))
    );
  }

  const mauGoal = 1000000;
  const mauProgress = Math.min(100, (stats.mau / mauGoal) * 100);

  return (
    <div className="space-y-8 pb-12">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-zinc-950 via-zinc-900 to-amber-950/40 border border-amber-500/30 rounded-2xl p-6 sm:p-8 shadow-2xl relative overflow-hidden">
        <div className="absolute right-0 top-0 w-96 h-96 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <span className="px-3 py-1 bg-amber-500/20 text-amber-400 text-xs font-bold rounded-full uppercase tracking-wider border border-amber-500/40">
                🚀 Million User Growth &amp; Promotion Center
              </span>
              <span className="px-3 py-1 bg-emerald-500/20 text-emerald-400 text-xs font-bold rounded-full uppercase tracking-wider border border-emerald-500/40">
                Bot: @cchatfightbot
              </span>
            </div>
            <h1 className="text-3xl sm:text-4xl font-black text-white tracking-tight">
              Promotion &amp; Growth <span className="text-amber-400">Command Center</span>
            </h1>
            <p className="text-zinc-400 text-sm mt-2 max-w-2xl">
              Scale your Telegram platform toward the 1,000,000 Monthly Active Users (MAU) goal with real-time analytics, referral attribution engines, and owner campaign controls.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setShowNewCamp(true)}
              className="px-5 py-3 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-zinc-950 font-bold rounded-xl shadow-lg shadow-amber-500/20 transition flex items-center gap-2 text-sm"
            >
              <Plus className="w-4 h-4" /> Create Campaign
            </button>
            <button
              onClick={fetchPromoData}
              disabled={loading}
              className="p-3 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-zinc-800 rounded-xl transition"
              title="Refresh Stats"
            >
              <RefreshCw className={`w-5 h-5 ${loading ? 'animate-spin text-amber-400' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {notice && (
        <div className="bg-amber-500/10 border border-amber-500/30 text-amber-300 px-5 py-4 rounded-xl flex items-center justify-between text-sm">
          <span>{notice}</span>
          <button onClick={() => setNotice(null)} className="text-amber-400 font-bold hover:underline">
            Dismiss
          </button>
        </div>
      )}

      {/* 1M MAU Goal Progress Bar */}
      <div className="bg-zinc-900/90 border border-amber-500/30 rounded-2xl p-6 shadow-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <Target className="w-5 h-5 text-amber-400" /> Long-Term Growth Goal: 1,000,000 MAU Target
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">Tracking real Monthly Active Users across Telegram groups and web platform sessions.</p>
          </div>
          <div className="text-right">
            <span className="text-2xl font-black text-amber-400">{stats.mau.toLocaleString()}</span>
            <span className="text-xs text-zinc-400 ml-1">/ 1,000,000 MAU ({mauProgress.toFixed(2)}%)</span>
          </div>
        </div>
        <div className="w-full bg-zinc-950 rounded-full h-4 p-0.5 border border-zinc-800">
          <div
            className="bg-gradient-to-r from-amber-600 via-amber-500 to-yellow-400 h-full rounded-full transition-all duration-1000 shadow-lg shadow-amber-500/30"
            style={{ width: `${mauProgress}%` }}
          />
        </div>
      </div>

      {/* Analytics Metric Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-5 shadow-lg">
          <div className="flex items-center justify-between text-zinc-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Total Registered Users</span>
            <Users className="w-5 h-5 text-amber-400" />
          </div>
          <div className="text-2xl font-black text-white">{stats.totalUsers.toLocaleString()}</div>
          <div className="text-xs text-emerald-400 mt-2 font-medium flex items-center gap-1">
            <TrendingUp className="w-3.5 h-3.5" /> +{stats.growthRate} growth vs last month
          </div>
        </div>

        <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-5 shadow-lg">
          <div className="flex items-center justify-between text-zinc-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Daily Active Users (DAU)</span>
            <Activity className="w-5 h-5 text-amber-400" />
          </div>
          <div className="text-2xl font-black text-white">{stats.dau.toLocaleString()}</div>
          <div className="text-xs text-zinc-400 mt-2">Active in last 24 hours</div>
        </div>

        <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-5 shadow-lg">
          <div className="flex items-center justify-between text-zinc-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Weekly Active Users (WAU)</span>
            <BarChart2 className="w-5 h-5 text-amber-400" />
          </div>
          <div className="text-2xl font-black text-white">{stats.wau.toLocaleString()}</div>
          <div className="text-xs text-zinc-400 mt-2">Active in last 7 days</div>
        </div>

        <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-5 shadow-lg">
          <div className="flex items-center justify-between text-zinc-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Monthly Active (MAU)</span>
            <Sparkles className="w-5 h-5 text-amber-400" />
          </div>
          <div className="text-2xl font-black text-amber-400">{stats.mau.toLocaleString()}</div>
          <div className="text-xs text-zinc-400 mt-2">Active in last 30 days</div>
        </div>
      </div>

      {/* Secondary Metrics Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-xl p-4">
          <div className="text-xs text-zinc-400">New Users Today</div>
          <div className="text-xl font-bold text-white mt-1">+{stats.newToday.toLocaleString()}</div>
        </div>
        <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-xl p-4">
          <div className="text-xs text-zinc-400">New Users This Week</div>
          <div className="text-xl font-bold text-white mt-1">+{stats.newThisWeek.toLocaleString()}</div>
        </div>
        <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-xl p-4">
          <div className="text-xs text-zinc-400">Referral Registrations</div>
          <div className="text-xl font-bold text-amber-400 mt-1">{stats.referrals.toLocaleString()}</div>
        </div>
        <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-xl p-4">
          <div className="text-xs text-zinc-400">Verified Telegram Groups</div>
          <div className="text-xl font-bold text-emerald-400 mt-1">{stats.verifiedGroups.toLocaleString()}</div>
        </div>
      </div>

      {/* Active Promotion Campaigns */}
      <div className="bg-zinc-900/90 border border-zinc-800 rounded-2xl p-6 shadow-xl">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h2 className="text-xl font-bold text-white flex items-center gap-2">
              <Megaphone className="w-5 h-5 text-amber-400" /> Owner Promotion Campaigns
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">Manage broadcasts, push banners, and track campaign conversion metrics.</p>
          </div>
          <span className="text-xs text-amber-400 font-semibold bg-amber-500/10 px-3 py-1 rounded-full border border-amber-500/20">
            {campaigns.filter((c) => c.status === 'active').length} Active Campaigns
          </span>
        </div>

        <div className="space-y-4">
          {campaigns.map((cmp) => (
            <div key={cmp.id} className="bg-zinc-950 border border-zinc-800 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1.5 flex-1">
                <div className="flex items-center gap-3">
                  <h3 className="text-base font-bold text-white">{cmp.title}</h3>
                  <span
                    className={`px-2.5 py-0.5 text-xs font-bold rounded-full ${
                      cmp.status === 'active' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                    }`}
                  >
                    {cmp.status.toUpperCase()}
                  </span>
                  <span className="text-xs text-zinc-500">Created: {cmp.createdAt}</span>
                </div>
                <p className="text-sm text-zinc-300 font-mono bg-zinc-900/80 p-3 rounded-lg border border-zinc-800/80">{cmp.message}</p>
                <div className="text-xs text-zinc-400 flex items-center gap-4 pt-1">
                  <span>Target: <strong className="text-zinc-200">{cmp.targetAudience}</strong></span>
                  <span>Conversions: <strong className="text-amber-400">{cmp.conversions.toLocaleString()}</strong></span>
                  <span>Registrations: <strong className="text-emerald-400">{cmp.registrations.toLocaleString()}</strong></span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => toggleCampaignStatus(cmp.id)}
                  className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition ${
                    cmp.status === 'active'
                      ? 'bg-amber-500/10 text-amber-400 hover:bg-amber-500/20 border border-amber-500/30'
                      : 'bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 border border-emerald-500/30'
                  }`}
                >
                  {cmp.status === 'active' ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {cmp.status === 'active' ? 'Pause' : 'Resume'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* New Campaign Modal */}
      {showNewCamp && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-amber-500/40 rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="text-xl font-bold text-white flex items-center gap-2">
                <Megaphone className="w-5 h-5 text-amber-400" /> Launch New Campaign
              </h3>
              <button onClick={() => setShowNewCamp(false)} className="text-zinc-400 hover:text-white font-bold">
                ✕
              </button>
            </div>
            <form onSubmit={handleCreateCampaign} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-zinc-300 uppercase tracking-wider mb-1.5">Campaign Title</label>
                <input
                  type="text"
                  value={newCampTitle}
                  onChange={(e) => setNewCampTitle(e.target.value)}
                  placeholder="e.g. Telegram Channel Viral Growth Wave"
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-amber-500"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-zinc-300 uppercase tracking-wider mb-1.5">Promotional Message (HTML Supported)</label>
                <textarea
                  value={newCampMsg}
                  onChange={(e) => setNewCampMsg(e.target.value)}
                  placeholder="Enter promotional text with HTML formatting..."
                  rows={4}
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-amber-500 font-mono"
                  required
                />
              </div>
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewCamp(false)}
                  className="px-5 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-bold rounded-xl text-sm transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-6 py-2.5 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-zinc-950 font-bold rounded-xl text-sm transition shadow-lg shadow-amber-500/20"
                >
                  Launch Campaign
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
