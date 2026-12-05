import React, { useState } from 'react';
import { Star, Crown, CheckCircle2, ShieldCheck, Zap, Sparkles, ExternalLink } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { GlobalQuoteBox } from '../components/GlobalQuoteBox';

interface SubscriptionPageProps {
  onNavigateAuth: () => void;
}

export const SubscriptionPage: React.FC<SubscriptionPageProps> = ({ onNavigateAuth }) => {
  const { user } = useAuth();
  const [selectedTier, setSelectedTier] = useState<'free' | 'monthly' | 'yearly'>('monthly');
  const [notice, setNotice] = useState<string | null>(null);

  const handleSubscribe = (tier: 'free' | 'monthly' | 'yearly') => {
    if (tier === 'free') {
      setNotice('You are currently on the Free Plan. Unlimited access is active!');
      return;
    }
    const stars = tier === 'monthly' ? 150 : 1200;
    window.open(`https://t.me/cchatfightbot?start=donate_${stars}`, '_blank');
  };

  return (
    <div className="space-y-8 pb-12">
      {/* Header Banner */}
      <section className="glass-panel relative overflow-hidden rounded-3xl p-6 sm:p-10">
        <div className="absolute -right-12 -top-12 h-64 w-64 rounded-full bg-pink-500/10 blur-3xl pointer-events-none" />
        <div className="absolute -left-12 -bottom-12 h-64 w-64 rounded-full bg-purple-500/10 blur-3xl pointer-events-none" />
        
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-6">
          <div className="space-y-2 max-w-xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-pink-400/30 bg-pink-500/10 px-3.5 py-1 text-[11px] font-mono font-bold text-pink-300">
              <Sparkles className="h-3.5 w-3.5 text-pink-400 animate-pulse" />
              <span>KRISH GROUP RANKING PRO · PREMIUM SUBSCRIPTIONS</span>
            </div>
            <h1 className="ultra-gradient-text font-display text-3xl font-bold tracking-tight sm:text-4xl">
              ୨୧ Kawaii &amp; Neon VIP Plans ୨୧
            </h1>
            <p className="text-xs leading-relaxed text-zinc-300">
              Unlock Voice Chat Music streaming, Video Center HD playback, Auto-Delete Security Guard, and Priority Ranking sync securely via official Telegram Stars (<code className="text-amber-300">XTR</code>).
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <a
              href="https://t.me/cchatfightbot?start=start"
              target="_blank"
              rel="noopener noreferrer"
              className="glass-btn-primary inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-xs font-bold shadow-lg shadow-purple-500/20"
            >
              <Crown className="h-4 w-4 text-amber-300" />
              Open Telegram Bot
            </a>
          </div>
        </div>
      </section>

      {notice && (
        <div className="flex items-center gap-2 rounded-2xl border border-pink-400/40 bg-pink-500/15 px-4 py-3 text-xs text-pink-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-pink-400" />
          <span>{notice}</span>
        </div>
      )}

      {/* Subscription Plans Grid */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
        {/* Free Plan */}
        <div className="glass-panel relative rounded-3xl p-6 sm:p-8 flex flex-col justify-between border border-white/10 hover:border-pink-500/30 transition-all">
          <div className="space-y-4">
            <div className="inline-flex items-center gap-1.5 rounded-xl bg-white/5 px-3 py-1 font-mono text-[11px] font-bold text-zinc-300">
              ♡ FREE PLAN
            </div>
            <div>
              <h3 className="font-display text-2xl font-bold text-white">0 ⭐</h3>
              <p className="text-xs text-zinc-400">Forever Free · Unlimited Base Access</p>
            </div>
            <ul className="space-y-2.5 text-xs text-zinc-300 pt-2">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                <span>Group ranking tracking &amp; daily XP</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                <span>Basic moderation &amp; tag system</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                <span>Web dashboard &amp; 50+ minigames</span>
              </li>
            </ul>
          </div>
          <div className="pt-6">
            <button
              type="button"
              onClick={() => handleSubscribe('free')}
              className="glass-btn-secondary w-full rounded-2xl py-3 text-xs font-bold"
            >
              Active Plan
            </button>
          </div>
        </div>

        {/* Monthly Plan */}
        <div className="neon-card-purple relative rounded-3xl p-6 sm:p-8 flex flex-col justify-between border border-purple-500/50 shadow-xl shadow-purple-500/10">
          <div className="absolute -top-3 right-6 rounded-full bg-gradient-to-r from-purple-600 to-pink-600 px-3 py-0.5 font-mono text-[10px] font-bold text-white uppercase shadow">
            ✨ MOST POPULAR
          </div>
          <div className="space-y-4">
            <div className="inline-flex items-center gap-1.5 rounded-xl bg-purple-500/20 px-3 py-1 font-mono text-[11px] font-bold text-purple-300">
              ✨ MONTHLY VIP
            </div>
            <div>
              <h3 className="font-display text-2xl font-bold text-white">150 ⭐ <span className="text-xs font-normal text-zinc-400">/ month</span></h3>
              <p className="text-xs text-purple-200">Valid for 30 Days · Auto-Renewable</p>
            </div>
            <ul className="space-y-2.5 text-xs text-zinc-200 pt-2">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-purple-400 shrink-0" />
                <span>Full Voice Chat Music &amp; PyTgCalls Studio</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-purple-400 shrink-0" />
                <span>HD Video Center &amp; Byte-Range Streaming</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-purple-400 shrink-0" />
                <span>Auto-Delete Media Guard &amp; Sticker Kang</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-purple-400 shrink-0" />
                <span>Priority Ranking Sync &amp; Custom VIP Badge</span>
              </li>
            </ul>
          </div>
          <div className="pt-6">
            <button
              type="button"
              onClick={() => handleSubscribe('monthly')}
              className="glass-btn-primary w-full rounded-2xl py-3 text-xs font-bold flex items-center justify-center gap-2"
            >
              <Star className="h-4 w-4 fill-amber-300 text-amber-300" />
              Subscribe Monthly (150 ⭐)
            </button>
          </div>
        </div>

        {/* Yearly Plan */}
        <div className="neon-card-gold relative rounded-3xl p-6 sm:p-8 flex flex-col justify-between border border-amber-400/50 shadow-xl shadow-amber-500/10">
          <div className="absolute -top-3 right-6 rounded-full bg-gradient-to-r from-amber-500 to-yellow-400 px-3 py-0.5 font-mono text-[10px] font-bold text-zinc-950 uppercase shadow">
            💎 BEST VALUE (SAVE 33%)
          </div>
          <div className="space-y-4">
            <div className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500/20 px-3 py-1 font-mono text-[11px] font-bold text-amber-300">
              💎 YEARLY SUPREME
            </div>
            <div>
              <h3 className="font-display text-2xl font-bold text-white">1,200 ⭐ <span className="text-xs font-normal text-zinc-400">/ year</span></h3>
              <p className="text-xs text-amber-200">Valid for 365 Days · Priority Support</p>
            </div>
            <ul className="space-y-2.5 text-xs text-zinc-200 pt-2">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-amber-400 shrink-0" />
                <span>All Monthly VIP Features included</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-amber-400 shrink-0" />
                <span>2 Free Clone Bot Slots included</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-amber-400 shrink-0" />
                <span>Dedicated 24/7 Developer Support</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-amber-400 shrink-0" />
                <span>Global Hall of Fame Featured Spot</span>
              </li>
            </ul>
          </div>
          <div className="pt-6">
            <button
              type="button"
              onClick={() => handleSubscribe('yearly')}
              className="glass-btn-primary w-full rounded-2xl py-3 text-xs font-bold flex items-center justify-center gap-2 bg-gradient-to-r from-amber-500 to-yellow-500 text-zinc-950 hover:brightness-110"
            >
              <Crown className="h-4 w-4" />
              Subscribe Yearly (1,200 ⭐)
            </button>
          </div>
        </div>
      </div>

      {/* Global Quote Composer Demo Section */}
      <section className="space-y-4 pt-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-display text-xl font-bold text-white">
              Global Quote &amp; Message Preview
            </h2>
            <p className="text-xs text-zinc-400">
              Test our kawaii &amp; neon quote reply composer supporting multiple custom themes.
            </p>
          </div>
        </div>
        <GlobalQuoteBox
          quotedText="✨ Welcome to KRISH GROUP RANKING PRO! Explore Music, Video, Sticker & Ranking tools."
          quotedAuthor="Krish Kawaii Bot"
          onSendReply={(txt, q) => {
            setNotice(`Successfully sent reply: "${txt}" (quoting ${q?.author})`);
          }}
          defaultTheme="pink"
        />
      </section>
    </div>
  );
};
