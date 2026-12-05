import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  LogIn,
  RefreshCw,
  Send,
  Star,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface StarPaymentRow {
  id: number;
  invoicePayload: string;
  telegramUserId: string | null;
  telegramUsername: string | null;
  chatId: string;
  starsAmount: number;
  currency: string;
  title: string;
  status: string;
  telegramPaymentChargeId: string | null;
  createdAt: string;
  paidAt: string | null;
}

interface StarsSummaryPayload {
  totalStarsConfirmed: number;
  confirmedCount: number;
  pendingCount: number;
  botUsername: string | null;
  payments: StarPaymentRow[];
}

interface DonationsPageProps {
  onNavigateAuth: () => void;
}

const STAR_TIERS = [
  { stars: 50, label: 'Supporter Spark', badge: 'BRONZE STAR' },
  { stars: 100, label: 'Community Booster', badge: 'SILVER STAR' },
  { stars: 250, label: 'VIP Patron', badge: 'GOLD STAR' },
  { stars: 500, label: 'Guild Sponsor', badge: 'PURPLE NEON' },
  { stars: 1000, label: 'Supreme Legend', badge: 'ROYAL CROWN' },
];

export const DonationsPage: React.FC<DonationsPageProps> = ({ onNavigateAuth }) => {
  const { user, getIdToken } = useAuth();
  const [summary, setSummary] = useState<StarsSummaryPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [starsAmount, setStarsAmount] = useState<number>(100);
  const [chatId, setChatId] = useState('');
  const [noteTitle, setNoteTitle] = useState('KRISH GROUP RANKING PRO Support');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadStars = useCallback(async () => {
    setLoading(true);
    try {
      const token = user ? await getIdToken() : null;
      const res = await apiRequest<StarsSummaryPayload>('/api/stars/summary', { token });
      setSummary(res);
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to load Telegram Stars ledger.',
      });
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    loadStars();
  }, [loadStars]);

  const handleSendInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onNavigateAuth();
      return;
    }
    if (!chatId.trim()) {
      setNotice({
        type: 'error',
        text: 'Enter your Telegram User/Chat ID (run /id in the bot) so Telegram delivers the official XTR invoice.',
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ message: string; payment: StarPaymentRow }>(
        '/api/stars/create-invoice',
        {
          method: 'POST',
          token,
          body: {
            chatId: chatId.trim(),
            starsAmount,
            title: noteTitle.trim() || 'KRISH GROUP RANKING PRO Support',
          },
        }
      );
      setNotice({ type: 'success', text: res.message });
      await loadStars();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to create Telegram Stars invoice.',
      });
    } finally {
      setBusy(false);
    }
  };

  const botUsername = summary?.botUsername || 'cchatfightbot';

  return (
    <div className="space-y-6">
      <section className="glass-panel rounded-3xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
              KRISH GROUP RANKING PRO · OFFICIAL TELEGRAM STARS (XTR)
            </p>
            <h1 className="ultra-gradient-text mt-1 font-display text-2xl font-bold tracking-tight sm:text-3xl">
              Telegram Stars &amp; Donations
            </h1>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-zinc-400">
              Official Telegram Bot API Stars integration (<code className="text-amber-300">currency: &quot;XTR&quot;</code>). Use{' '}
              <code className="text-amber-300">/donate [stars]</code> or{' '}
              <code className="text-amber-300">/stars</code> in Telegram, or dispatch an invoice below. Status flips to <strong>PAID</strong> only after Telegram&apos;s <code className="text-sky-300">successful_payment</code> callback.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={loadStars}
              disabled={loading}
              className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-amber-300' : ''}`} />
              Refresh Ledger
            </button>
            <a
              href={`https://t.me/${botUsername}?start=donate`}
              target="_blank"
              rel="noopener noreferrer"
              className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Donate via Bot DM
            </a>
          </div>
        </div>
      </section>

      {notice && (
        <div
          className={`flex items-center gap-2 rounded-2xl border px-4 py-3 text-xs ${
            notice.type === 'success'
              ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
              : 'border-rose-400/35 bg-rose-500/15 text-rose-200'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* KPI Cards */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="neon-card-gold rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Confirmed Stars Received</span>
            <Star className="h-4 w-4 fill-amber-400 text-amber-400" />
          </div>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {(summary?.totalStarsConfirmed ?? 0).toLocaleString()} ⭐
          </p>
          <p className="mt-1 font-mono text-[11px] text-amber-300">
            {summary?.confirmedCount ?? 0} Telegram-verified receipts
          </p>
        </div>

        <div className="neon-card-purple rounded-2xl p-5">
          <p className="text-xs text-zinc-400">Pending Invoices</p>
          <p className="mt-2 font-display text-3xl font-bold text-white tabular-nums">
            {(summary?.pendingCount ?? 0).toLocaleString()}
          </p>
          <p className="mt-1 font-mono text-[11px] text-purple-300">
            Awaiting Telegram successful_payment
          </p>
        </div>

        <div className="neon-card-blue rounded-2xl p-5">
          <p className="text-xs text-zinc-400">Invoice Currency</p>
          <p className="mt-2 font-display text-3xl font-bold text-white">XTR</p>
          <p className="mt-1 font-mono text-[11px] text-sky-300">Official Telegram Stars</p>
        </div>
      </section>

      {/* Create XTR Invoice Panel */}
      <section className="glass-panel rounded-3xl p-6 space-y-5">
        <div>
          <h2 className="font-display text-lg font-bold text-white">
            Dispatch Official Telegram Stars Invoice
          </h2>
          <p className="mt-1 text-xs text-zinc-400">
            Select a preset tier or enter a custom integer Stars amount (1 – 10,000 XTR).
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {STAR_TIERS.map((t) => {
            const active = starsAmount === t.stars;
            return (
              <button
                key={t.stars}
                type="button"
                onClick={() => setStarsAmount(t.stars)}
                className={`rounded-2xl border p-3.5 text-left transition-all ${
                  active
                    ? 'neon-card-gold border-amber-400/70'
                    : 'border-white/10 bg-white/[0.03] hover:border-purple-400/40'
                }`}
              >
                <p className="font-mono text-[10px] font-bold text-amber-300">{t.badge}</p>
                <p className="mt-1 font-display text-lg font-bold text-white">{t.stars} ⭐</p>
                <p className="text-[11px] text-zinc-400">{t.label}</p>
              </button>
            );
          })}
        </div>

        {!user ? (
          <button
            type="button"
            onClick={onNavigateAuth}
            className="glass-btn-primary inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold"
          >
            <LogIn className="h-4 w-4" />
            Sign In to Dispatch Stars Invoice
          </button>
        ) : (
          <form onSubmit={handleSendInvoice} className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-zinc-300">
                Telegram Chat / User ID
              </label>
              <input
                type="text"
                value={chatId}
                onChange={(e) => setChatId(e.target.value)}
                placeholder="e.g. 123456789 (run /id)"
                className="glass-input w-full rounded-xl px-3.5 py-2.5 text-xs"
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-zinc-300">
                Stars Amount (XTR)
              </label>
              <input
                type="number"
                min={1}
                max={10000}
                value={starsAmount}
                onChange={(e) => setStarsAmount(Math.max(1, Math.min(10000, Number(e.target.value) || 1)))}
                className="glass-input w-full rounded-xl px-3.5 py-2.5 text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-zinc-300">
                Invoice Title
              </label>
              <input
                type="text"
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                className="glass-input w-full rounded-xl px-3.5 py-2.5 text-xs"
              />
            </div>

            <div className="sm:col-span-3">
              <button
                type="submit"
                disabled={busy}
                className="glass-btn-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-bold disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {busy ? 'Sending XTR Invoice…' : `Send ${starsAmount} ⭐ Invoice on Telegram`}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Payment Ledger */}
      <section className="glass-panel overflow-hidden rounded-3xl">
        <div className="border-b border-white/10 px-6 py-4">
          <h2 className="font-display text-base font-bold text-white">
            Stars Transaction Ledger ({summary?.payments.length ?? 0})
          </h2>
        </div>
        {!summary || summary.payments.length === 0 ? (
          <div className="p-8 text-center text-xs text-zinc-400">
            No Stars invoices issued yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 font-mono text-[11px] text-zinc-400 uppercase">
                  <th className="px-6 py-3">Title</th>
                  <th className="px-4 py-3">Target Chat / User</th>
                  <th className="px-4 py-3">Stars</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Charge ID</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {summary.payments.map((p) => (
                  <tr key={p.id}>
                    <td className="px-6 py-3 font-semibold text-white">{p.title}</td>
                    <td className="px-4 py-3 font-mono text-[11px] text-zinc-300">
                      {p.telegramUsername ? `@${p.telegramUsername}` : p.chatId}
                    </td>
                    <td className="px-4 py-3 font-mono font-bold text-amber-300">
                      {p.starsAmount} XTR
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-md px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                          p.status === 'paid'
                            ? 'border border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                            : 'border border-amber-400/40 bg-amber-500/15 text-amber-200'
                        }`}
                      >
                        {p.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-zinc-400">
                      {p.telegramPaymentChargeId || 'Awaiting confirmation'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
