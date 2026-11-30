import React, { useState } from 'react';
import {
  ArrowUpRight,
  Bot,
  Check,
  Copy,
  ExternalLink,
  Send,
  Share2,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';

export const OFFICIAL_BOT_USERNAME = 'cchatfightbot';
export const OFFICIAL_INVITE_URL = 'https://t.me/cchatfightbot?startgroup=true';

interface AddToGroupCardProps {
  compact?: boolean;
  onOpenGrowthCenter?: () => void;
}

export const AddToGroupCard: React.FC<AddToGroupCardProps> = ({
  compact = false,
  onOpenGrowthCenter,
}) => {
  const [copied, setCopied] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const [showShareFallback, setShowShareFallback] = useState(false);

  const shareText = `Bring KRISH GROUP RANKING PRO (@${OFFICIAL_BOT_USERNAME}) to your Telegram group: ${OFFICIAL_INVITE_URL}`;
  const telegramShareHref = `https://t.me/share/url?url=${encodeURIComponent(
    OFFICIAL_INVITE_URL
  )}&text=${encodeURIComponent(
    'Bring KRISH GROUP RANKING PRO to your Telegram group — real-time group rankings, moderation, and verified activity.'
  )}`;

  const handleCopyInviteLink = async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(OFFICIAL_INVITE_URL);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = OFFICIAL_INVITE_URL;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2600);
    } catch {
      setShareFeedback('Unable to access clipboard. Copy the link directly from the box above.');
      setTimeout(() => setShareFeedback(null), 3500);
    }
  };

  const handleShareBot = async () => {
    setShareFeedback(null);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'KRISH GROUP RANKING PRO — Add to Telegram Group',
          text: `Add @${OFFICIAL_BOT_USERNAME} to your Telegram group for verified rankings and tools.`,
          url: OFFICIAL_INVITE_URL,
        });
        setShareFeedback('Invitation shared.');
        setTimeout(() => setShareFeedback(null), 2600);
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }

    // Iframe-safe fallback: copy share message and expose direct Telegram Share anchor
    setShowShareFallback(true);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(shareText);
        setShareFeedback('Share message copied. You can also forward directly on Telegram below.');
      } else {
        setShareFeedback('Use the direct Telegram share link below to forward this invitation.');
      }
    } catch {
      setShareFeedback('Use the direct Telegram share link below to forward this invitation.');
    }
  };

  return (
    <section
      aria-label="Add KRISH GROUP RANKING PRO to Telegram Group"
      className="relative overflow-hidden rounded-3xl border border-amber-400/25 bg-[#080912] text-white shadow-[0_24px_60px_-28px_rgba(139,92,246,0.35)]"
    >
      {/* Subtle luxury obsidian radial accents (restrained, non-distracting) */}
      <div
        className="pointer-events-none absolute -top-28 -right-24 h-72 w-72 rounded-full bg-violet-600/20 blur-3xl"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute -bottom-32 -left-20 h-64 w-64 rounded-full bg-amber-500/12 blur-3xl"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-amber-400/60 to-transparent"
        aria-hidden="true"
      />

      <div className={`relative ${compact ? 'p-6 sm:p-7' : 'p-6 sm:p-8'}`}>
        {/* Header */}
        <div className="flex flex-col justify-between gap-5 lg:flex-row lg:items-start">
          <div className="flex items-start gap-4">
            <div className="flex h-13 w-13 shrink-0 items-center justify-center rounded-2xl border border-amber-400/35 bg-gradient-to-br from-[#14172b] to-[#0D1021] text-amber-400 shadow-[0_0_24px_rgba(234,179,8,0.18)]">
              <Bot className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <p className="font-mono text-[11px] font-semibold tracking-[0.2em] text-amber-400 uppercase">
                OFFICIAL TELEGRAM BOT · @{OFFICIAL_BOT_USERNAME}
              </p>
              <h2 className="mt-1 font-display text-xl font-bold tracking-tight text-white sm:text-2xl">
                KRISH GROUP RANKING PRO
              </h2>
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-300">
                Bring KRISH GROUP RANKING PRO to your Telegram group. Add the bot, configure the
                required permissions and start using its available features.
              </p>
            </div>
          </div>

          {onOpenGrowthCenter && (
            <button
              type="button"
              onClick={onOpenGrowthCenter}
              className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-xl border border-violet-400/35 bg-[#0D1021] px-3.5 py-2 text-xs font-semibold text-violet-200 transition hover:border-violet-400/70 hover:text-white"
            >
              Open Growth Center
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Invitation URL Display Strip */}
        <div className="mt-6 flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#0D1021]/90 p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-slate-400 uppercase">
              Direct Group Invitation Link
            </p>
            <a
              href={OFFICIAL_INVITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-0.5 block truncate font-mono text-xs font-medium text-amber-300 transition hover:text-amber-200 sm:text-sm"
            >
              {OFFICIAL_INVITE_URL}
            </a>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={handleCopyInviteLink}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.04] px-3.5 py-2 text-xs font-semibold text-white transition hover:border-amber-400/50 hover:bg-white/[0.08]"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-amber-400" />
                  <span>Copy Invite Link</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* All Required Action Buttons */}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <a
            href={OFFICIAL_INVITE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-400 px-5 py-2.5 text-xs font-bold text-[#080912] shadow-[0_8px_24px_-6px_rgba(234,179,8,0.45)] transition hover:from-amber-400 hover:to-yellow-300"
          >
            <UserPlus className="h-4 w-4" />
            Add to Group
          </a>

          <a
            href={OFFICIAL_INVITE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-violet-400/50 bg-violet-600/20 px-4 py-2.5 text-xs font-semibold text-violet-100 transition hover:border-violet-400 hover:bg-violet-600/35 hover:text-white"
          >
            <Send className="h-3.5 w-3.5 text-violet-300" />
            Add Bot to Telegram
          </a>

          <a
            href={OFFICIAL_INVITE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-400/35 bg-[#0D1021] px-4 py-2.5 text-xs font-semibold text-amber-200 transition hover:border-amber-400/70 hover:text-white"
          >
            <ExternalLink className="h-3.5 w-3.5 text-amber-400" />
            Invite Bot
          </a>

          <button
            type="button"
            onClick={handleShareBot}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2.5 text-xs font-semibold text-slate-100 transition hover:border-violet-400/50 hover:bg-white/[0.08]"
          >
            <Share2 className="h-3.5 w-3.5 text-violet-300" />
            Share Bot
          </button>
        </div>

        {(shareFeedback || showShareFallback) && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-400/25 bg-violet-500/10 px-3.5 py-2 text-xs text-violet-100">
            <span>{shareFeedback || 'Forward this invitation directly inside Telegram:'}</span>
            <a
              href={telegramShareHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-amber-300 underline decoration-amber-400/50 underline-offset-2 hover:text-amber-200"
            >
              Share on Telegram
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
          </div>
        )}

        {/* Concise Group Admin Setup Steps */}
        {!compact && (
          <div className="mt-6 grid grid-cols-1 gap-3 border-t border-white/10 pt-5 md:grid-cols-3">
            <div className="rounded-2xl border border-white/8 bg-[#0D1021]/75 p-4">
              <p className="font-mono text-[11px] font-bold text-amber-400">STEP 01</p>
              <p className="mt-1 text-xs font-semibold text-white">Select Your Group</p>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Open the invitation link and pick a Telegram group where you have permission to add
                members.
              </p>
            </div>
            <div className="rounded-2xl border border-white/8 bg-[#0D1021]/75 p-4">
              <p className="font-mono text-[11px] font-bold text-violet-400">STEP 02</p>
              <p className="mt-1 text-xs font-semibold text-white">Grant Admin Permissions</p>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Promote @{OFFICIAL_BOT_USERNAME} to Administrator so Telegram delivers real group
                commands and member updates.
              </p>
            </div>
            <div className="rounded-2xl border border-white/8 bg-[#0D1021]/75 p-4">
              <div className="flex items-center gap-1.5 font-mono text-[11px] font-bold text-emerald-400">
                <ShieldCheck className="h-3.5 w-3.5" />
                STEP 03 · VERIFIED ONLY
              </div>
              <p className="mt-1 text-xs font-semibold text-white">Automatic Telegram Confirmation</p>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Groups appear in Growth Center only after Telegram confirms live membership via
                webhook events — never from link clicks.
              </p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
