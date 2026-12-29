import React, { useState } from 'react';
import { Sparkles, Bot, AlertCircle, RefreshCw, LogIn, CheckCircle2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { apiRequest } from '../../lib/api';

export function AiRecapPage() {
  const { user, getIdToken } = useAuth();
  const [recap, setRecap] = useState('');
  const [insights, setInsights] = useState<string[]>([]);
  const [quotaInfo, setQuotaInfo] = useState<{ usedToday: number; dailyLimit: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function generateRecap() {
    if (!user) return;
    setLoading(true);
    setError('');
    try {
      const token = await getIdToken();
      const json = await apiRequest<{
        ok: boolean;
        recap: string;
        insights?: string[];
        quota?: { usedToday: number; dailyLimit: number };
      }>('/api/arena/ai-recap', { method: 'POST', token });
      setRecap(json.recap);
      setInsights(json.insights || []);
      if (json.quota) setQuotaInfo(json.quota);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error generating AI recap');
    } finally {
      setLoading(false);
    }
  }

  function navigateTo(path: string) {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  if (!user) {
    return (
      <div className="max-w-lg mx-auto my-8 rounded-2xl bg-zinc-900/90 border border-indigo-500/30 p-8 text-center space-y-4">
        <Bot className="w-10 h-10 text-indigo-400 mx-auto" />
        <h2 className="text-xl font-bold text-white">Sign In Required</h2>
        <p className="text-sm text-zinc-400">Sign in to generate your personalized DB-verified Arena AI briefing.</p>
        <button
          onClick={() => navigateTo('/login')}
          className="inline-flex items-center gap-2 px-5 py-2.5 bg-amber-500 text-black font-bold rounded-xl text-sm"
        >
          <LogIn className="w-4 h-4" /> Sign In
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-3xl mx-auto pb-12">
      <div className="bg-gradient-to-r from-zinc-900 to-black border border-indigo-500/30 rounded-2xl p-6 md:p-8 flex items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
            <Bot className="w-8 h-8" />
          </div>
          <div>
            <h1 className="text-2xl md:text-3xl font-black text-white">AI Season Recap</h1>
            <p className="text-zinc-400 text-sm mt-1">
              Verified PostgreSQL performance summary powered by KRISH Analytics.
            </p>
          </div>
        </div>
        {quotaInfo && (
          <div className="text-right text-xs font-mono text-zinc-400 tabular-nums shrink-0">
            AI Quota: <strong className="text-indigo-300">{quotaInfo.usedToday}/{quotaInfo.dailyLimit}</strong>
          </div>
        )}
      </div>

      {error && (
        <div className="p-4 bg-red-950/40 border border-red-500/40 rounded-xl text-red-300 text-sm flex items-center gap-2">
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
          {error}
        </div>
      )}

      <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-6 md:p-8 shadow-xl space-y-6">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold text-white flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-indigo-400" />
            Verified Briefing
          </h3>
          <button
            onClick={generateRecap}
            disabled={loading}
            className="flex items-center gap-2 px-5 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-xl transition shadow-lg shadow-indigo-600/20 disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Synthesizing...' : 'Generate AI Recap'}
          </button>
        </div>

        <div className="bg-zinc-950/80 border border-zinc-800/80 rounded-2xl p-6 min-h-[140px] space-y-4">
          {recap ? (
            <>
              <p className="text-zinc-200 text-base leading-relaxed">{recap}</p>
              {insights.length > 0 && (
                <ul className="space-y-2 border-t border-zinc-800 pt-4">
                  {insights.map((line, i) => (
                    <li key={i} className="flex items-start gap-2 text-xs text-zinc-300">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <p className="text-zinc-500 text-sm text-center py-8">
              Click &ldquo;Generate AI Recap&rdquo; for a verified ranking &amp; activity summary.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
