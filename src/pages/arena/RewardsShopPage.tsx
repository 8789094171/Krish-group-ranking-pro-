import React, { useEffect, useState } from 'react';
import { ShoppingBag, Zap, Check, AlertCircle, History } from 'lucide-react';

interface ShopItem {
  key: string;
  name: string;
  type: string;
  cost: number;
  description: string;
  purchased: boolean;
}

interface LedgerEntry {
  id: number;
  amount: number;
  source: string;
  description: string;
  createdAt: string;
}

export function RewardsShopPage() {
  const [xp, setXp] = useState(0);
  const [items, setItems] = useState<ShopItem[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [buyingKey, setBuyingKey] = useState<string | null>(null);

  async function loadShop() {
    try {
      const res = await fetch('/api/arena/shop');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load shop');
      setXp(json.xp);
      setItems(json.items || []);
      setLedger(json.ledger || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error loading shop');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadShop();
  }, []);

  async function handleBuy(itemKey: string) {
    setBuyingKey(itemKey);
    setError('');
    setSuccessMsg('');
    try {
      const res = await fetch('/api/arena/shop/buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemKey }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Purchase failed');
      setSuccessMsg(`Successfully purchased ${json.item.name}!`);
      await loadShop();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Purchase failed');
    } finally {
      setBuyingKey(null);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-amber-400"></div>
      </div>
    );
  }

  return (
    <div className="space-y-8 max-w-5xl mx-auto pb-12">
      <div className="bg-gradient-to-r from-zinc-900 via-zinc-900/90 to-black border border-amber-500/30 rounded-2xl p-6 md:p-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6 shadow-2xl">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <ShoppingBag className="w-8 h-8" />
          </div>
          <div>
            <h1 className="text-2xl md:text-3xl font-black text-white">XP Vault & Rewards Shop</h1>
            <p className="text-zinc-400 text-sm mt-1">Spend your earned XP to acquire elite badges, crowns, and custom themes.</p>
          </div>
        </div>

        <div className="bg-zinc-950/80 border border-amber-500/30 px-6 py-3 rounded-2xl flex items-center gap-3 shadow-inner">
          <Zap className="w-6 h-6 text-amber-400 animate-pulse" />
          <div>
            <p className="text-xs text-zinc-400 font-semibold uppercase tracking-wider">Vault Balance</p>
            <p className="text-2xl font-black text-amber-400">{xp} XP</p>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-red-950/40 border border-red-500/40 rounded-xl text-red-300 text-sm flex items-center gap-2">
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
          {error}
        </div>
      )}

      {successMsg && (
        <div className="p-4 bg-emerald-950/40 border border-emerald-500/40 rounded-xl text-emerald-300 text-sm flex items-center gap-2">
          <Check className="w-5 h-5 text-emerald-400 shrink-0" />
          {successMsg}
        </div>
      )}

      {/* Rewards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {items.map((item) => {
          const canAfford = xp >= item.cost;
          return (
            <div
              key={item.key}
              className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-6 shadow-xl flex flex-col justify-between hover:border-amber-500/30 transition"
            >
              <div>
                <div className="flex items-center justify-between mb-4">
                  <span className="bg-amber-500/10 text-amber-400 text-xs font-bold px-3 py-1 rounded-full border border-amber-500/20 uppercase">
                    {item.type}
                  </span>
                  <span className="text-amber-400 font-black text-base flex items-center gap-1">
                    <Zap className="w-4 h-4" /> {item.cost} XP
                  </span>
                </div>

                <h3 className="text-lg font-bold text-white mb-2">{item.name}</h3>
                <p className="text-zinc-400 text-sm mb-6">{item.description}</p>
              </div>

              <div>
                {item.purchased ? (
                  <button
                    disabled
                    className="w-full flex items-center justify-center gap-2 py-3 bg-zinc-800 text-emerald-400 font-bold rounded-xl text-sm border border-zinc-700 cursor-not-allowed"
                  >
                    <Check className="w-4 h-4" /> Owned
                  </button>
                ) : (
                  <button
                    onClick={() => handleBuy(item.key)}
                    disabled={!canAfford || buyingKey === item.key}
                    className={`w-full py-3 rounded-xl font-bold text-sm transition shadow-lg flex items-center justify-center gap-2 ${
                      canAfford
                        ? 'bg-amber-500 hover:bg-amber-400 text-black shadow-amber-500/20'
                        : 'bg-zinc-800 text-zinc-500 border border-zinc-700 cursor-not-allowed'
                    }`}
                  >
                    {buyingKey === item.key ? (
                      <span className="animate-spin w-4 h-4 border-2 border-black border-t-transparent rounded-full"></span>
                    ) : (
                      <ShoppingBag className="w-4 h-4" />
                    )}
                    {canAfford ? 'Purchase Item' : 'Insufficient XP'}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* XP Transaction Ledger */}
      <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-6 md:p-8 shadow-xl space-y-4">
        <h2 className="text-xl font-bold text-white flex items-center gap-2">
          <History className="w-5 h-5 text-amber-400" />
          XP Transaction Ledger
        </h2>
        <div className="divide-y divide-zinc-800/80">
          {ledger.length === 0 ? (
            <p className="text-zinc-500 text-sm py-4 text-center">No XP transactions recorded yet.</p>
          ) : (
            ledger.map((tx) => (
              <div key={tx.id} className="py-3 flex items-center justify-between text-sm">
                <div>
                  <p className="font-semibold text-white">{tx.description}</p>
                  <p className="text-xs text-zinc-500">{new Date(tx.createdAt).toLocaleString()}</p>
                </div>
                <span className={`font-black ${tx.amount > 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                  {tx.amount > 0 ? `+${tx.amount}` : tx.amount} XP
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
