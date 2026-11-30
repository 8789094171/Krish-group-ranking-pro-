import React from 'react';
import { Terminal, Shield, Users, Trophy } from 'lucide-react';

export const CommandCenterPage: React.FC = () => {
  return (
    <div className="space-y-6">
      <div className="rounded-3xl border border-amber-400/25 bg-[#08090D] p-6 sm:p-8 text-white shadow-[0_24px_60px_-28px_rgba(139,92,246,0.35)]">
        <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
          KRISH GROUP RANKING PRO · UNIVERSAL COMMAND CENTER
        </p>
        <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
          Telegram Bot Command Directory
        </h1>
        <p className="mt-2 max-w-2xl text-xs leading-relaxed text-slate-300">
          Browse all implemented Telegram bot commands across Basic, Ranking, Tag System, Moderation, Broadcast, Multi-Bot, and Admin categories.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-3xl border border-white/10 bg-[#08090D] p-6 space-y-4">
          <h2 className="font-display text-base font-bold text-amber-400">Core &amp; Ranking Commands</h2>
          <div className="space-y-2 text-xs font-mono text-slate-300">
            <p><code>/start</code> — Welcome screen &amp; invite link</p>
            <p><code>/help</code> — Full command guide</p>
            <p><code>/leaderboard</code> — Global Top 10/20/50/100 rankings</p>
            <p><code>/rank</code> or <code>/myrank</code> — Personal &amp; group score</p>
            <p><code>/invite</code> — Add-to-group quick link</p>
          </div>
        </div>

        <div className="rounded-3xl border border-white/10 bg-[#08090D] p-6 space-y-4">
          <h2 className="font-display text-base font-bold text-violet-400">Moderation &amp; Tag Commands</h2>
          <div className="space-y-2 text-xs font-mono text-slate-300">
            <p><code>/tagall</code> · <code>/tagadmins</code> · <code>/tagstop</code></p>
            <p><code>/ban</code> · <code>/kick</code> · <code>/mute</code> · <code>/warn</code></p>
            <p><code>/gbroadcast</code> · <code>/cbroadcast</code> · <code>/stopcast</code></p>
            <p><code>/growthstats</code> — Admin growth verification</p>
          </div>
        </div>
      </div>
    </div>
  );
};
