import React, { useEffect, useState } from 'react';
import { Activity, Cpu, Database, RefreshCw, CheckCircle2 } from 'lucide-react';
import { apiRequest } from '../lib/api';

export const SystemHealthPage: React.FC = () => {
  const [health, setHealth] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  const loadHealth = () => {
    setLoading(true);
    apiRequest('/api/health')
      .then((res) => setHealth(res))
      .catch(() => setHealth(null))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadHealth();
  }, []);

  return (
    <div className="space-y-6">
      <div className="rounded-3xl border border-amber-400/25 bg-[#08090D] p-6 sm:p-8 text-white shadow-[0_24px_60px_-28px_rgba(139,92,246,0.35)]">
        <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
          KRISH GROUP RANKING PRO · SYSTEM HEALTH CENTER
        </p>
        <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
          Backend Diagnostics &amp; Uptime
        </h1>
        <p className="mt-2 max-w-2xl text-xs leading-relaxed text-slate-300">
          Real-time Cloud Run telemetry, database latency, memory consumption, and process uptime monitor.
        </p>
      </div>

      <div className="rounded-3xl border border-white/10 bg-[#08090D] p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-base font-bold text-white">Live Health Diagnostics</h2>
          <button
            type="button"
            onClick={loadHealth}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/30 bg-[#111525] px-3.5 py-1.5 text-xs font-semibold text-amber-200"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Status
          </button>
        </div>

        {health ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 font-mono text-xs">
            <div className="rounded-2xl border border-white/8 bg-[#111525] p-4">
              <span className="text-slate-400">Status</span>
              <p className="mt-1 text-base font-bold text-emerald-400 uppercase flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4" /> {health.status}
              </p>
            </div>
            <div className="rounded-2xl border border-white/8 bg-[#111525] p-4">
              <span className="text-slate-400">Uptime</span>
              <p className="mt-1 text-base font-bold text-white tabular-nums">
                {Math.floor((health.uptimeSeconds || 0) / 60)} minutes
              </p>
            </div>
            <div className="rounded-2xl border border-white/8 bg-[#111525] p-4">
              <span className="text-slate-400">Memory Usage</span>
              <p className="mt-1 text-base font-bold text-amber-300 tabular-nums">
                {health.memoryMb || 0} MB
              </p>
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-400">Unable to load health status.</p>
        )}
      </div>
    </div>
  );
};
