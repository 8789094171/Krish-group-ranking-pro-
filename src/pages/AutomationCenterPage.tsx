import React from 'react';
import { Bot, Cpu, Megaphone, ShieldCheck, Zap } from 'lucide-react';

export const AutomationCenterPage: React.FC = () => {
  return (
    <div className="space-y-6">
      <div className="rounded-3xl border border-amber-400/25 bg-[#08090D] p-6 sm:p-8 text-white shadow-[0_24px_60px_-28px_rgba(139,92,246,0.35)]">
        <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
          KRISH GROUP RANKING PRO · AUTOMATION CENTER
        </p>
        <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
          Broadcast Automation &amp; Cron Scheduler
        </h1>
        <p className="mt-2 max-w-2xl text-xs leading-relaxed text-slate-300">
          Manage automated background workers, cron synchronization ticks, FloodWait safety pauses, and scheduled group broadcast queues.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-white/10 bg-[#111525] p-5">
          <Megaphone className="h-5 w-5 text-amber-400 mb-2" />
          <h2 className="font-display text-base font-bold text-white">Broadcast Scheduler</h2>
          <p className="mt-1 text-xs text-slate-400">Ticks every minute to process pending queues with rate-limit protection.</p>
        </div>
        <div className="rounded-2xl border border-white/10 bg-[#111525] p-5">
          <Bot className="h-5 w-5 text-violet-400 mb-2" />
          <h2 className="font-display text-base font-bold text-white">Clone Bot Watchdog</h2>
          <p className="mt-1 text-xs text-slate-400">Ensures isolated multi-bot runtimes stay connected 24/7.</p>
        </div>
        <div className="rounded-2xl border border-white/10 bg-[#111525] p-5">
          <ShieldCheck className="h-5 w-5 text-emerald-400 mb-2" />
          <h2 className="font-display text-base font-bold text-white">Webhook Health Monitor</h2>
          <p className="mt-1 text-xs text-slate-400">Automatic recovery and pending update reconciliation.</p>
        </div>
      </div>
    </div>
  );
};
