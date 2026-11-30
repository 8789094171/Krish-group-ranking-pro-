import React from 'react';
import { ShieldCheck, AlertTriangle, Lock } from 'lucide-react';

export const SecurityCenterPage: React.FC = () => {
  return (
    <div className="space-y-6">
      <div className="rounded-3xl border border-amber-400/25 bg-[#08090D] p-6 sm:p-8 text-white shadow-[0_24px_60px_-28px_rgba(139,92,246,0.35)]">
        <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
          KRISH GROUP RANKING PRO · SECURITY CENTER
        </p>
        <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
          Group Security &amp; Firebase Hardening
        </h1>
        <p className="mt-2 max-w-2xl text-xs leading-relaxed text-slate-300">
          Enforce anti-link protection, flood control, anti-spam filters, and hardened Firestore security rules.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-white/10 bg-[#111525] p-5">
          <ShieldCheck className="h-5 w-5 text-emerald-400 mb-2" />
          <h2 className="font-display text-base font-bold text-white">Firestore Rules</h2>
          <p className="mt-1 text-xs text-slate-400">Eight Pillars hardened rules deployed and validated.</p>
        </div>
        <div className="rounded-2xl border border-white/10 bg-[#111525] p-5">
          <Lock className="h-5 w-5 text-amber-400 mb-2" />
          <h2 className="font-display text-base font-bold text-white">Webhook Secrets</h2>
          <p className="mt-1 text-xs text-slate-400">X-Telegram-Bot-Api-Secret-Token verification enforced.</p>
        </div>
        <div className="rounded-2xl border border-white/10 bg-[#111525] p-5">
          <AlertTriangle className="h-5 w-5 text-violet-400 mb-2" />
          <h2 className="font-display text-base font-bold text-white">Anti-Spam Filters</h2>
          <p className="mt-1 text-xs text-slate-400">Automatic rejection of unauthorized broadcast or link spam.</p>
        </div>
      </div>
    </div>
  );
};
