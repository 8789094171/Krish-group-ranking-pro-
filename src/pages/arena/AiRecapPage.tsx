import React, { useState } from 'react';
import { Sparkles, Bot, AlertCircle, RefreshCw } from 'lucide-react';

export function AiRecapPage() {
  const [recap, setRecap] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function generateRecap() {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/arena/ai-recap', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to generate AI recap');
      setRecap(json.recap);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error generating AI recap');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6 max-w-3xl mx-auto pb-12">
      <div className="bg-gradient-to-r from-zinc-900 to-black border border-indigo-500/30 rounded-2xl p-6 md:p-8 flex items-center gap-4">
        <div className="w-14 h-14 rounded-2xl bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
          <Bot className="w-8 h-8" />
        </div>
        <div>
          <h1 className="text-2xl md:text-3xl font-black text-white">Gemini AI Season Recap</h1>
          <p className="text-zinc-400 text-sm mt-1">Generate an intelligent AI briefing of group activity and seasonal ranking highlights.</p>
        </div>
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
            AI Group Briefing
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

        <div className="bg-zinc-950/80 border border-zinc-800/80 rounded-2xl p-6 min-h-[160px] flex items-center justify-center text-center">
          {recap ? (
            <p className="text-zinc-200 text-lg leading-relaxed italic">"{recap}"</p>
          ) : (
            <p className="text-zinc-500 text-sm">Click "Generate AI Recap" to prompt Gemini for a live ranking briefing.</p>
          )}
        </div>
      </div>
    </div>
  );
}
