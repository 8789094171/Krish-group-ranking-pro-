import React, { useState } from 'react';
import { Star, Crown, CheckCircle2, ShieldCheck, Zap, Sparkles, ExternalLink } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { GlobalQuoteBox } from '../components/GlobalQuoteBox';

interface SubscriptionPageProps {
  onNavigateAuth: () => void;
}

export const SubscriptionPage: React.FC<SubscriptionPageProps> = ({ onNavigateAuth }) => {
  const { user } = useAuth();
  const [notice, setNotice] = useState<string | null>(null);
  const [plans, setPlans] = useState<{
    memberPaidMode: boolean;
    monthlyStars: number;
    monthlyDays: number;
    yearlyStars: number;
    yearlyDays: number;
  }>({
    memberPaidMode: false,
    monthlyStars: 0,
    monthlyDays: 30,
    yearlyStars: 0,
    yearlyDays: 365,
  });

  const [totalCommands, setTotalCommands] = useState<number | null>(null);

  React.useEffect(() => {
    fetch('/api/stars/plans')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && typeof data.monthlyStars === 'number') {
          setPlans(data);
        }
      })
      .catch(() => {});
    fetch('/api/live/global-stats')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (typeof data?.totals?.totalCommands === 'number') {
          setTotalCommands(data.totals.totalCommands);
        }
      })
      .catch(() => {});
  }, []);

  const handleOwnerNotice = () => {
    setNotice('Bot Owner & authorized Platform Admins always enjoy 100% Free & Unlimited access across all suites.');
  };

  return (
    <div className="space-y-8 pb-12">
      {/* Header Banner */}
      <section className="glass-panel relative overflow-hidden rounded-3xl p-6 sm:p-10">
        <div className="absolute -right-12 -top-12 h-64 w-64 rounded-full bg-amber-500/10 blur-3xl pointer-events-none" />
        <div className="absolute -left-12 -bottom-12 h-64 w-64 rounded-full bg-purple-500/10 blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-wrap items-center justify-between gap-6">
          <div className="space-y-2 max-w-xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-amber-400/30 bg-amber-500/10 px-3.5 py-1 text-[11px] font-mono font-bold text-amber-300">
              <Sparkles className="h-3.5 w-3.5 text-amber-400" />
              <span>
                {plans.memberPaidMode
                  ? 'KRISH GROUP RANKING PRO · OWNER FREE · MEMBERS PAID'
                  : 'KRISH GROUP RANKING PRO · OWNER FREE · MEMBERS FREE'}
              </span>
            </div>
            <h1 className="ultra-gradient-text font-display text-3xl font-bold tracking-tight sm:text-4xl">
              {plans.memberPaidMode
                ? '👑 Membership & Paid VIP Plans'
                : '👑 100% Free Access — Owner & Members'}
            </h1>
            <p className="text-xs leading-relaxed text-zinc-300">
              {plans.memberPaidMode ? (
                <>
                  100% Free &amp; Unlimited access for the Bot Owner. Members unlock all AI, PIC WORK Studio, Tag All, Challenges, Group Games, Analytics, and Smart Tools with official Telegram Stars (<code className="text-amber-300">XTR</code>).
                </>
              ) : (
                <>
                  100% Free &amp; Unlimited access for both the Bot Owner and all Group Members! All {totalCommands ? `${totalCommands.toLocaleString()} ` : ''}commands, AI Chat, PIC WORK Studio, Tag All, Challenges, Group Games, Analytics, and Smart Tools are open at <code className="text-emerald-300">0 ⭐</code>.
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <a
              href="https://t.me/cchatfightbot?start=subscribe_monthly"
              target="_blank"
              rel="noopener noreferrer"
              className="glass-btn-primary inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-xs font-bold shadow-lg shadow-amber-500/20"
            >
              <Crown className="h-4 w-4 text-amber-300" />
              Open Telegram Bot
            </a>
          </div>
        </div>
      </section>

      {notice && (
        <div className="flex items-center gap-2 rounded-2xl border border-amber-400/40 bg-amber-500/15 px-4 py-3 text-xs text-amber-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-amber-400" />
          <span>{notice}</span>
        </div>
      )}

      {/* Subscription Plans Grid */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
        {/* Owner Free Tier */}
        <div className="glass-panel relative rounded-3xl p-6 sm:p-8 flex flex-col justify-between border border-amber-400/30 hover:border-amber-400/60 transition-all">
          <div className="space-y-4">
            <div className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500/15 px-3 py-1 font-mono text-[11px] font-bold text-amber-300">
              👑 BOT OWNER ACCESS
            </div>
            <div>
              <h3 className="font-display text-2xl font-bold text-white">0 ⭐ <span className="text-xs font-normal text-emerald-400">/ Lifetime Free</span></h3>
              <p className="text-xs text-zinc-400">Exclusively for Bot Owner &amp; Admins</p>
            </div>
            <ul className="space-y-2.5 text-xs text-zinc-300 pt-2">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                <span>All {totalCommands ? `${totalCommands.toLocaleString()} ` : ''}commands 100% Free &amp; Unlimited</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                <span>Grant or revoke Member VIP (/addpremium)</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                <span>Configure plan pricing (/setprice, /setduration)</span>
              </li>
            </ul>
          </div>
          <div className="pt-6">
            <button
              type="button"
              onClick={handleOwnerNotice}
              className="glass-btn-secondary w-full rounded-2xl py-3 text-xs font-bold"
            >
              Owner Policy Info
            </button>
          </div>
        </div>

        {/* Member Access Card */}
        <div className="neon-card-purple relative rounded-3xl p-6 sm:p-8 flex flex-col justify-between border border-purple-500/50 shadow-xl shadow-purple-500/10">
          <div className="absolute -top-3 right-6 rounded-full bg-gradient-to-r from-purple-600 to-pink-600 px-3 py-0.5 font-mono text-[10px] font-bold text-white uppercase shadow">
            {plans.memberPaidMode ? '✨ MEMBER PAID PLAN' : '🎉 100% FREE FOR MEMBERS'}
          </div>
          <div className="space-y-4">
            <div className="inline-flex items-center gap-1.5 rounded-xl bg-purple-500/20 px-3 py-1 font-mono text-[11px] font-bold text-purple-300">
              {plans.memberPaidMode ? '⭐ MONTHLY VIP' : '🎉 MEMBER FREE ACCESS'}
            </div>
            <div>
              {plans.memberPaidMode ? (
                <>
                  <h3 className="font-display text-2xl font-bold text-white">{plans.monthlyStars} ⭐ <span className="text-xs font-normal text-zinc-400">/ {plans.monthlyDays} days</span></h3>
                  <p className="text-xs text-purple-200">Full Paid Access for Group Members</p>
                </>
              ) : (
                <>
                  <h3 className="font-display text-2xl font-bold text-white">0 ⭐ <span className="text-xs font-normal text-emerald-400">/ Free Unlimited</span></h3>
                  <p className="text-xs text-purple-200">All Features Free for Every Member</p>
                </>
              )}
            </div>
            <ul className="space-y-2.5 text-xs text-zinc-200 pt-2">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-purple-400 shrink-0" />
                <span>Tag All, Group Challenges &amp; Group Games</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-purple-400 shrink-0" />
                <span>PIC WORK AI Studio &amp; Video Center</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-purple-400 shrink-0" />
                <span>Daily Rewards, Badges, Analytics &amp; Polls</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-purple-400 shrink-0" />
                <span>{plans.memberPaidMode ? 'Instant auto-activation via Telegram Stars' : 'Zero payment required — start using immediately'}</span>
              </li>
            </ul>
          </div>
          <div className="pt-6">
            <a
              href={plans.memberPaidMode ? 'https://t.me/cchatfightbot?start=subscribe_monthly' : 'https://t.me/cchatfightbot?start=menu'}
              target="_blank"
              rel="noopener noreferrer"
              className="glass-btn-primary w-full rounded-2xl py-3 text-xs font-bold flex items-center justify-center gap-2"
            >
              <Star className="h-4 w-4 fill-amber-300 text-amber-300" />
              {plans.memberPaidMode ? `Subscribe Monthly (${plans.monthlyStars} ⭐)` : 'Use Free in Telegram Bot'}
            </a>
          </div>
        </div>

        {/* Yearly / Voluntary Support Card */}
        <div className="neon-card-gold relative rounded-3xl p-6 sm:p-8 flex flex-col justify-between border border-amber-400/50 shadow-xl shadow-amber-500/10">
          <div className="absolute -top-3 right-6 rounded-full bg-gradient-to-r from-amber-500 to-yellow-400 px-3 py-0.5 font-mono text-[10px] font-bold text-zinc-950 uppercase shadow">
            {plans.memberPaidMode ? '💎 BEST VALUE' : '⭐ OPTIONAL SUPPORT'}
          </div>
          <div className="space-y-4">
            <div className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500/20 px-3 py-1 font-mono text-[11px] font-bold text-amber-300">
              {plans.memberPaidMode ? '💎 YEARLY SUPREME' : '💎 ALL SUITES UNLOCKED'}
            </div>
            <div>
              {plans.memberPaidMode ? (
                <>
                  <h3 className="font-display text-2xl font-bold text-white">{plans.yearlyStars.toLocaleString()} ⭐ <span className="text-xs font-normal text-zinc-400">/ {plans.yearlyDays} days</span></h3>
                  <p className="text-xs text-amber-200">Annual Member Access · Priority Support</p>
                </>
              ) : (
                <>
                  <h3 className="font-display text-2xl font-bold text-white">0 ⭐ <span className="text-xs font-normal text-emerald-400">/ Free Forever</span></h3>
                  <p className="text-xs text-amber-200">Optional /donate Stars Support Only</p>
                </>
              )}
            </div>
            <ul className="space-y-2.5 text-xs text-zinc-200 pt-2">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-amber-400 shrink-0" />
                <span>All {totalCommands ? `${totalCommands.toLocaleString()} ` : ''}commands free for Owner &amp; Members</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-amber-400 shrink-0" />
                <span>Multi-Bot Clone &amp; Group Link Dashboard</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-amber-400 shrink-0" />
                <span>Full Group Moderation &amp; Smart Tools</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-amber-400 shrink-0" />
                <span>Priority Ranking Sync &amp; Live Leaderboards</span>
              </li>
            </ul>
          </div>
          <div className="pt-6">
            <a
              href={plans.memberPaidMode ? 'https://t.me/cchatfightbot?start=subscribe_yearly' : 'https://t.me/cchatfightbot?start=help'}
              target="_blank"
              rel="noopener noreferrer"
              className="glass-btn-primary w-full rounded-2xl py-3 text-xs font-bold flex items-center justify-center gap-2 bg-gradient-to-r from-amber-500 to-yellow-500 text-zinc-950 hover:brightness-110"
            >
              <Crown className="h-4 w-4" />
              {plans.memberPaidMode ? `Subscribe Yearly (${plans.yearlyStars.toLocaleString()} ⭐)` : 'Open Bot & Explore Commands'}
            </a>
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
          quotedText="✨ Welcome to KRISH GROUP RANKING PRO! Explore Video, Sticker, AI & Ranking tools."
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
