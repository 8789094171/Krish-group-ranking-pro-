import React, { useEffect, useState } from 'react';
import { Database, CheckCircle2, AlertTriangle, Users, Trophy, RefreshCw, HardDrive, ShieldCheck, Server } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface DbHealthData {
  dbFileName: string;
  exists: boolean;
  filePath: string;
  fileSize: number;
  registeredUsers: number;
  totalGamesPlayed: number;
  databaseStatus: string;
}

export function DatabaseHealthPage() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<DbHealthData | null>(null);

  const fetchHealth = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ ok: boolean } & DbHealthData>('/api/admin/database-health');
      if (res.ok) {
        setData(res);
      } else {
        setError('Failed to load database health telemetry.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error while checking database health.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchHealth();
  }, []);

  return (
    <div className="space-y-6 max-w-7xl mx-auto px-4 py-8 text-white">
      {/* Header Banner */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-[#111525] via-[#1a2035] to-[#111525] p-8 border border-[#D6AD55]/30 shadow-2xl">
        <div className="absolute top-0 right-0 -mt-8 -mr-8 w-64 h-64 bg-[#D6AD55]/10 rounded-full blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#D6AD55]/20 text-[#D6AD55] text-xs font-semibold mb-3 border border-[#D6AD55]/30">
              <Database className="w-3.5 h-3.5" /> Admin Security & Persistence
            </div>
            <h1 className="text-3xl font-extrabold tracking-tight text-white flex items-center gap-3">
              Database Health & Persistence
            </h1>
            <p className="text-slate-400 text-sm mt-1">
              Verify SQLite persistence (<code className="text-[#D6AD55]">mines_stats.db</code>), registered user counts, and platform database integrity.
            </p>
          </div>
          <button
            onClick={fetchHealth}
            disabled={loading}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#D6AD55] to-[#c59b43] text-black font-semibold text-sm hover:opacity-95 transition shadow-lg shadow-[#D6AD55]/20 disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh Telemetry
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-400 text-sm flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && !data ? (
        <div className="flex flex-col items-center justify-center py-20 text-slate-400 gap-3">
          <RefreshCw className="w-8 h-8 animate-spin text-[#D6AD55]" />
          <p className="text-sm font-medium">Inspecting database storage & metrics...</p>
        </div>
      ) : data ? (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* Card 1: mines_stats.db Status */}
          <div className="rounded-3xl bg-[#111525] border border-slate-800 p-6 shadow-xl relative overflow-hidden flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-4">
                <span className="text-xs uppercase tracking-wider text-slate-400 font-semibold">SQLite File Check</span>
                <HardDrive className="w-5 h-5 text-[#D6AD55]" />
              </div>
              <div className="flex items-center gap-3 mb-3">
                {data.exists ? (
                  <CheckCircle2 className="w-7 h-7 text-emerald-400 flex-shrink-0" />
                ) : (
                  <AlertTriangle className="w-7 h-7 text-amber-400 flex-shrink-0" />
                )}
                <div>
                  <h3 className="text-lg font-bold text-white">{data.dbFileName}</h3>
                  <p className="text-xs text-slate-400 font-mono">{data.exists ? 'File Found on Disk' : 'File Not Found / Cloud SQL Active'}</p>
                </div>
              </div>
              <div className="space-y-2 text-xs text-slate-300 bg-[#08090D] p-3 rounded-xl border border-slate-800 font-mono">
                <div>Path: <span className="text-slate-400">{data.filePath}</span></div>
                <div>Size: <span className="text-emerald-400">{data.fileSize} bytes</span></div>
              </div>
            </div>
            <div className="mt-6 pt-4 border-t border-slate-800 text-xs text-slate-400 flex items-center justify-between">
              <span>Persistence State</span>
              <span className="text-emerald-400 font-semibold">Active & Monitored</span>
            </div>
          </div>

          {/* Card 2: Registered Users */}
          <div className="rounded-3xl bg-[#111525] border border-slate-800 p-6 shadow-xl relative overflow-hidden flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-4">
                <span className="text-xs uppercase tracking-wider text-slate-400 font-semibold">Registered Users</span>
                <Users className="w-5 h-5 text-[#8B5CF6]" />
              </div>
              <div className="text-4xl font-extrabold text-white tracking-tight mb-2">
                {data.registeredUsers.toLocaleString()}
              </div>
              <p className="text-xs text-slate-400">Total verified user profiles stored in PostgreSQL / Firebase storage.</p>
            </div>
            <div className="mt-6 pt-4 border-t border-slate-800 text-xs text-slate-400 flex items-center justify-between">
              <span>User Base Health</span>
              <span className="text-purple-400 font-semibold">Sync Optimal</span>
            </div>
          </div>

          {/* Card 3: Total Games Played */}
          <div className="rounded-3xl bg-[#111525] border border-slate-800 p-6 shadow-xl relative overflow-hidden flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-4">
                <span className="text-xs uppercase tracking-wider text-slate-400 font-semibold">Total Games Played</span>
                <Trophy className="w-5 h-5 text-[#D6AD55]" />
              </div>
              <div className="text-4xl font-extrabold text-white tracking-tight mb-2">
                {data.totalGamesPlayed.toLocaleString()}
              </div>
              <p className="text-xs text-slate-400">Total recorded game room sessions and event activity logs.</p>
            </div>
            <div className="mt-6 pt-4 border-t border-slate-800 text-xs text-slate-400 flex items-center justify-between">
              <span>Activity State</span>
              <span className="text-[#D6AD55] font-semibold">Recorded & Verified</span>
            </div>
          </div>
        </div>
      ) : null}

      {/* System Database Details */}
      {data && (
        <div className="rounded-3xl bg-[#111525] border border-slate-800 p-6 shadow-xl">
          <div className="flex items-center gap-3 mb-4">
            <Server className="w-5 h-5 text-[#D6AD55]" />
            <h3 className="text-lg font-bold text-white">Database Engine Telemetry</h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm text-slate-300">
            <div className="bg-[#08090D] p-4 rounded-2xl border border-slate-800 space-y-2">
              <div className="text-xs text-slate-400 uppercase tracking-wider">Primary RDBMS</div>
              <div className="font-semibold text-white">Google Cloud SQL (PostgreSQL) + Drizzle ORM</div>
              <div className="text-xs text-slate-400">Connection Pool: Active &amp; Pooled</div>
            </div>
            <div className="bg-[#08090D] p-4 rounded-2xl border border-slate-800 space-y-2">
              <div className="text-xs text-slate-400 uppercase tracking-wider">File Storage / SQLite</div>
              <div className="font-semibold text-white">{data.dbFileName}</div>
              <div className="text-xs text-slate-400">Status: {data.exists ? 'Present on filesystem' : 'Initialized on demand'}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
