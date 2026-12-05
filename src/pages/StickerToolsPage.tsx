import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Edit3,
  Eye,
  LogIn,
  Plus,
  RefreshCw,
  Sticker,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface StickerPackRecord {
  id: number;
  packName: string;
  packTitle: string;
  packType: string;
  ownerTelegramId: string;
  botUsername: string;
  stickerCount: number;
  clonedFromPack: string | null;
  lastError: string | null;
  createdAt: string;
}

interface InspectedSticker {
  file_id: string;
  file_unique_id: string;
  emoji?: string;
  is_animated?: boolean;
  is_video?: boolean;
}

interface InspectedPack {
  name: string;
  title: string;
  sticker_type: string;
  stickers: InspectedSticker[];
}

interface StickerToolsPageProps {
  onNavigateAuth: () => void;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const str = typeof reader.result === 'string' ? reader.result : '';
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = () => reject(new Error('Failed to read selected image file.'));
    reader.readAsDataURL(file);
  });
}

export const StickerToolsPage: React.FC<StickerToolsPageProps> = ({ onNavigateAuth }) => {
  const { user, getIdToken } = useAuth();
  const [packs, setPacks] = useState<StickerPackRecord[]>([]);
  const [botUsername, setBotUsername] = useState<string>('cchatfightbot');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Create / Add Sticker form
  const [ownerTelegramId, setOwnerTelegramId] = useState('');
  const [packShortName, setPackShortName] = useState('');
  const [packTitle, setPackTitle] = useState('');
  const [emoji, setEmoji] = useState('✨');
  const [stickerFile, setStickerFile] = useState<File | null>(null);

  // Inspect Pack form
  const [inspectName, setInspectName] = useState('');
  const [inspectedPack, setInspectedPack] = useState<InspectedPack | null>(null);

  // Rename form
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameTitleInput, setRenameTitleInput] = useState('');

  const loadPacks = useCallback(async () => {
    setLoading(true);
    try {
      const token = user ? await getIdToken() : null;
      const res = await apiRequest<{ packs: StickerPackRecord[]; botUsername: string }>(
        '/api/stickers',
        { token }
      );
      setPacks(res.packs || []);
      if (res.botUsername) setBotUsername(res.botUsername);
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to load sticker packs.',
      });
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken]);

  useEffect(() => {
    loadPacks();
  }, [loadPacks]);

  const handleKangUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onNavigateAuth();
      return;
    }
    if (!stickerFile) {
      setNotice({ type: 'error', text: 'Select a PNG, JPG, or WEBP sticker image first.' });
      return;
    }
    if (!ownerTelegramId.trim() || !/^\d+$/.test(ownerTelegramId.trim())) {
      setNotice({
        type: 'error',
        text: 'Telegram User ID (numeric) is required by Telegram Bot API to own the sticker pack.',
      });
      return;
    }

    setBusy(true);
    setNotice(null);
    try {
      const imageBase64 = await readFileAsBase64(stickerFile);
      const token = await getIdToken();
      const res = await apiRequest<{
        packName: string;
        packLink: string;
        message: string;
      }>('/api/stickers/kang-upload', {
        method: 'POST',
        token,
        body: {
          ownerTelegramId: ownerTelegramId.trim(),
          packShortName: packShortName.trim() || undefined,
          packTitle: packTitle.trim() || undefined,
          emoji: emoji.trim() || '✨',
          imageBase64,
        },
      });
      setStickerFile(null);
      setNotice({ type: 'success', text: `${res.message} (${res.packLink})` });
      await loadPacks();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Telegram Bot API sticker upload failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleInspectPack = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectName.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const token = user ? await getIdToken() : null;
      const res = await apiRequest<{ stickerSet: InspectedPack }>(
        `/api/stickers/inspect?name=${encodeURIComponent(inspectName.trim())}`,
        { token }
      );
      setInspectedPack(res.stickerSet);
    } catch (err) {
      setInspectedPack(null);
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Sticker pack not found on Telegram.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRenamePack = async (packName: string) => {
    if (!user || !renameTitleInput.trim()) return;
    setBusy(true);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/stickers/${encodeURIComponent(packName)}/title`, {
        method: 'PATCH',
        token,
        body: { title: renameTitleInput.trim() },
      });
      setRenameTarget(null);
      setRenameTitleInput('');
      setNotice({ type: 'success', text: 'Sticker pack title updated on Telegram.' });
      await loadPacks();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to rename sticker pack.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteStickerFromSet = async (fileId: string) => {
    if (!user) return;
    setBusy(true);
    try {
      const token = await getIdToken();
      await apiRequest('/api/stickers/sticker', {
        method: 'DELETE',
        token,
        body: { fileId },
      });
      setNotice({ type: 'success', text: 'Sticker removed from Telegram pack.' });
      if (inspectedPack) {
        setInspectedPack({
          ...inspectedPack,
          stickers: inspectedPack.stickers.filter((s) => s.file_id !== fileId),
        });
      }
      await loadPacks();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to delete sticker.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="glass-panel rounded-3xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-amber-400 uppercase">
              KRISH GROUP RANKING PRO · STICKER KANG ENGINE
            </p>
            <h1 className="ultra-gradient-text mt-1 font-display text-2xl font-bold tracking-tight sm:text-3xl">
              Sticker Kang &amp; Telegram Pack Manager
            </h1>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-zinc-400">
              Official Telegram Bot API sticker management (<code className="text-amber-300">/kang</code>,{' '}
              <code className="text-amber-300">/stickerid</code>,{' '}
              <code className="text-amber-300">/packinfo</code>,{' '}
              <code className="text-amber-300">/packclone</code>,{' '}
              <code className="text-amber-300">/addsticker</code>,{' '}
              <code className="text-amber-300">/delsticker</code>,{' '}
              <code className="text-amber-300">/renamepack</code>). Images are automatically resized to 512x512 WebP via Sharp.
            </p>
          </div>
          <button
            type="button"
            onClick={loadPacks}
            disabled={loading}
            className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-amber-300' : ''}`} />
            Refresh Packs
          </button>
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

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Upload & Kang Form */}
        <section className="neon-card-gold rounded-3xl p-6">
          <h2 className="flex items-center gap-2 font-display text-lg font-bold text-white">
            <Plus className="h-4.5 w-4.5 text-amber-400" />
            Create / Add Sticker (512px WebP Auto-Convert)
          </h2>
          <p className="mt-1 text-xs text-zinc-400">
            Pack shortnames must end with <code className="text-amber-300">_by_{botUsername}</code> (added automatically if omitted).
          </p>

          {!user ? (
            <button
              type="button"
              onClick={onNavigateAuth}
              className="glass-btn-primary mt-5 inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold"
            >
              <LogIn className="h-4 w-4" />
              Sign In to Manage Sticker Packs
            </button>
          ) : (
            <form onSubmit={handleKangUpload} className="mt-4 space-y-3.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-zinc-300">
                    Your Telegram User ID
                  </label>
                  <input
                    type="text"
                    value={ownerTelegramId}
                    onChange={(e) => setOwnerTelegramId(e.target.value)}
                    placeholder="e.g. 123456789 (run /id in bot)"
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-zinc-300">Emoji</label>
                  <input
                    type="text"
                    value={emoji}
                    onChange={(e) => setEmoji(e.target.value)}
                    placeholder="✨"
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-zinc-300">
                    Pack Shortname (optional)
                  </label>
                  <input
                    type="text"
                    value={packShortName}
                    onChange={(e) => setPackShortName(e.target.value)}
                    placeholder={`krish_pack_by_${botUsername}`}
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-zinc-300">
                    Pack Title (for new pack)
                  </label>
                  <input
                    type="text"
                    value={packTitle}
                    onChange={(e) => setPackTitle(e.target.value)}
                    placeholder="Krish Neon Stickers"
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-zinc-300">
                  Image File (PNG, JPG, WEBP — converted to 512px WEBP)
                </label>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => setStickerFile(e.target.files?.[0] || null)}
                  className="glass-input w-full rounded-xl p-2 text-xs"
                  required
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="glass-btn-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-bold disabled:opacity-50"
              >
                <Sticker className="h-4 w-4" />
                {busy ? 'Processing & Uploading to Telegram…' : 'Kang Sticker to Pack'}
              </button>
            </form>
          )}
        </section>

        {/* Live Pack Inspector */}
        <section className="neon-card-purple rounded-3xl p-6 space-y-4">
          <h2 className="flex items-center gap-2 font-display text-lg font-bold text-white">
            <Eye className="h-4.5 w-4.5 text-purple-400" />
            Inspect Telegram Sticker Pack
          </h2>
          <form onSubmit={handleInspectPack} className="flex gap-2">
            <input
              type="text"
              value={inspectName}
              onChange={(e) => setInspectName(e.target.value)}
              placeholder="Enter pack shortname or t.me/addstickers/... link"
              className="glass-input min-w-0 flex-1 rounded-xl px-3.5 py-2 text-xs"
            />
            <button
              type="submit"
              disabled={busy}
              className="glass-btn-neon-purple shrink-0 rounded-xl px-4 py-2 text-xs font-semibold"
            >
              Inspect
            </button>
          </form>

          {inspectedPack ? (
            <div className="space-y-3 rounded-2xl border border-white/10 bg-black/45 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-display text-sm font-bold text-white">{inspectedPack.title}</p>
                  <p className="font-mono text-[11px] text-purple-300">
                    {inspectedPack.name} · {inspectedPack.stickers.length} stickers ·{' '}
                    {inspectedPack.sticker_type}
                  </p>
                </div>
                <a
                  href={`https://t.me/addstickers/${inspectedPack.name}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
                >
                  Open in Telegram
                </a>
              </div>

              <div className="grid max-h-56 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
                {inspectedPack.stickers.slice(0, 24).map((st, idx) => (
                  <div
                    key={st.file_unique_id || idx}
                    className="flex flex-col items-center justify-between rounded-xl border border-white/10 bg-white/[0.03] p-2 text-center"
                  >
                    <span className="text-xl">{st.emoji || '✨'}</span>
                    <span className="mt-1 font-mono text-[10px] text-zinc-400">#{idx + 1}</span>
                    {user && (
                      <button
                        type="button"
                        onClick={() => handleDeleteStickerFromSet(st.file_id)}
                        className="mt-1 text-[10px] text-rose-400 hover:underline"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="rounded-2xl border border-dashed border-white/15 p-8 text-center text-xs text-zinc-400">
              Enter any public Telegram sticker pack name above to inspect live Telegram API contents.
            </p>
          )}
        </section>
      </div>

      {/* Stored Packs Table */}
      <section className="glass-panel overflow-hidden rounded-3xl">
        <div className="border-b border-white/10 px-6 py-4">
          <h2 className="font-display text-base font-bold text-white">
            Managed Sticker Packs ({packs.length})
          </h2>
        </div>

        {packs.length === 0 ? (
          <div className="p-8 text-center text-xs text-zinc-400">
            No packs tracked yet. Reply to a sticker or image in Telegram with <code className="text-amber-300">/kang</code> or create one above.
          </div>
        ) : (
          <div className="divide-y divide-white/10">
            {packs.map((p) => (
              <div
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 text-xs"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-white">{p.packTitle}</p>
                  <p className="font-mono text-[11px] text-zinc-400">
                    {p.packName} · Owner TG: {p.ownerTelegramId} · Stickers: {p.stickerCount}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {renameTarget === p.packName ? (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={renameTitleInput}
                        onChange={(e) => setRenameTitleInput(e.target.value)}
                        placeholder="New pack title"
                        className="glass-input rounded-lg px-2.5 py-1 text-xs"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleRenamePack(p.packName)}
                        className="glass-btn-primary rounded-lg px-2.5 py-1 text-xs font-bold"
                      >
                        Save
                      </button>
                    </div>
                  ) : (
                    user && (
                      <button
                        type="button"
                        onClick={() => {
                          setRenameTarget(p.packName);
                          setRenameTitleInput(p.packTitle);
                        }}
                        className="glass-btn-secondary inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs"
                      >
                        <Edit3 className="h-3 w-3" />
                        Rename
                      </button>
                    )
                  )}
                  <button
                    type="button"
                    onClick={() => setInspectName(p.packName)}
                    className="glass-btn-neon-blue inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs"
                  >
                    <Eye className="h-3 w-3" />
                    Inspect
                  </button>
                  <a
                    href={`https://t.me/addstickers/${p.packName}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg border border-amber-400/35 bg-amber-500/15 px-2.5 py-1.5 font-semibold text-amber-200 hover:bg-amber-500/25"
                  >
                    Open Pack
                  </a>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
