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
  liveDb?: {
    storage: {
      pgStorageSupported: boolean;
      pgDatabasePretty: string | null;
      pgTablesPretty: string | null;
      pgTableCount: number;
      totalStoredDatabaseRecords: number;
      firestoreStorageNote: string;
    };
  };
}

export function DatabaseHealthPage() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<DbHealthData | null>(null);

  const fetchHealth = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ ok: boolean } & DbHealthData>('/api/admin/database-health', {
        cache: 'no-store',
      });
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
      <div className="glass-panel relative overflow-hidden rounded-3xl p-8">
        <div className="absolute top-0 right-0 -mt-8 -mr-8 w-64 h-64 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <p className="font-mono text-xs font-semibold tracking-wider text-amber-400 uppercase mb-2">
              Admin Security &amp; Live Persistence
            </p>
            <h1 className="ultra-gradient-text text-3xl font-extrabold tracking-tight flex items-center gap-3">
              Database Health &amp; Persistence
            </h1>
            <p className="text-zinc-400 text-sm mt-1">
              Live Cloud SQL PostgreSQL record counts, storage telemetry, and persistence checks.
            </p>
          </div>
          <button
            onClick={fetchHealth}
            disabled={loading}
            className="glass-btn-primary inline-flex shrink-0 items-center gap-2 whitespace-nowrap px-5 py-2.5 rounded-xl font-semibold text-sm disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Refreshing...' : 'Refresh Telemetry'}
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
          {/* Card 1: Cloud SQL Storage */}
          <div className="glass-card-3d rounded-3xl p-6 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-4">
                <span className="text-xs uppercase tracking-wider text-zinc-400 font-semibold">Cloud SQL Storage</span>
                <HardDrive className="w-5 h-5 text-amber-400" />
              </div>
              <div className="text-3xl font-extrabold text-white tracking-tight mb-2 tabular-nums">
                {data.liveDb?.storage.pgStorageSupported
                  ? data.liveDb.storage.pgDatabasePretty
                  : 'Unavailable'}
              </div>
              <p className="text-xs text-zinc-400">
                {data.liveDb
                  ? `${data.liveDb.storage.totalStoredDatabaseRecords.toLocaleString()} exact rows across ${data.liveDb.storage.pgTableCount} tables (Tables: ${data.liveDb.storage.pgTablesPretty}).`
                  : data.databaseStatus}
              </p>
            </div>
            <div className="mt-6 pt-4 border-t border-white/10 text-xs text-zinc-400 flex items-center justify-between">
              <span>Primary Database</span>
              <span className="text-emerald-400 font-semibold">Cloud SQL Active</span>
            </div>
          </div>

          {/* Card 2: Registered Users */}
          <div className="glass-card-3d rounded-3xl p-6 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-4">
                <span className="text-xs uppercase tracking-wider text-zinc-400 font-semibold">Registered Web Profiles</span>
                <Users className="w-5 h-5 text-amber-300" />
              </div>
              <div className="text-4xl font-extrabold text-white tracking-tight mb-2 tabular-nums">
                {data.registeredUsers.toLocaleString()}
              </div>
              <p className="text-xs text-zinc-400">Total verified web profiles stored in PostgreSQL &amp; Firebase Auth.</p>
            </div>
            <div className="mt-6 pt-4 border-t border-white/10 text-xs text-zinc-400 flex items-center justify-between">
              <span>User Base Health</span>
              <span className="text-amber-300 font-semibold">Live Query Verified</span>
            </div>
          </div>

          {/* Card 3: Total Games Played */}
          <div className="glass-card-3d rounded-3xl p-6 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-4">
                <span className="text-xs uppercase tracking-wider text-zinc-400 font-semibold">Total Games Played</span>
                <Trophy className="w-5 h-5 text-amber-400" />
              </div>
              <div className="text-4xl font-extrabold text-white tracking-tight mb-2 tabular-nums">
                {data.totalGamesPlayed.toLocaleString()}
              </div>
              <p className="text-xs text-zinc-400">Total recorded game room sessions persisted in PostgreSQL.</p>
            </div>
            <div className="mt-6 pt-4 border-t border-white/10 text-xs text-zinc-400 flex items-center justify-between">
              <span>Activity State</span>
              <span className="text-amber-400 font-semibold">Recorded &amp; Verified</span>
            </div>
          </div>
        </div>
      ) : null}

      {/* System Database Details */}
      {data && (
        <div className="glass-panel rounded-3xl p-6">
          <div className="flex items-center gap-3 mb-4">
            <Server className="w-5 h-5 text-amber-400" />
            <h3 className="text-lg font-bold text-white">Database Engine Telemetry</h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm text-zinc-300">
            <div className="bg-black/40 p-4 rounded-2xl border border-white/10 space-y-2">
              <div className="text-xs text-zinc-400 uppercase tracking-wider">Primary RDBMS</div>
              <div className="font-semibold text-white">Google Cloud SQL (PostgreSQL) + Drizzle ORM</div>
              <div className="text-xs text-zinc-400">{data.databaseStatus}</div>
            </div>
            <div className="bg-black/40 p-4 rounded-2xl border border-white/10 space-y-2">
              <div className="text-xs text-zinc-400 uppercase tracking-wider">Legacy SQLite &amp; Firestore Storage</div>
              <div className="font-semibold text-white">{data.dbFileName}: {data.exists ? `${data.fileSize} bytes` : 'Unused (PostgreSQL primary)'}</div>
              <div className="text-xs text-zinc-400">{data.liveDb?.storage.firestoreStorageNote || 'Firestore storage byte size is not exposed via SDK.'}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
