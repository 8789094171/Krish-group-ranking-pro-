import React, { useState } from 'react';
import { Smile, Menu, Send, Quote, X, Sparkles } from 'lucide-react';

export type QuoteThemeKey = 'blue' | 'pink' | 'lavender' | 'gold' | 'neon';

interface GlobalQuoteBoxProps {
  quotedText?: string;
  quotedAuthor?: string;
  onSendReply?: (text: string, quote?: { text: string; author: string }) => void;
  defaultTheme?: QuoteThemeKey;
}

const THEME_STYLES: Record<QuoteThemeKey, { bg: string; border: string; text: string; author: string; accent: string }> = {
  blue: {
    bg: 'bg-sky-500/10 dark:bg-sky-950/30',
    border: 'border-l-4 border-sky-400',
    text: 'text-sky-100',
    author: 'text-sky-300 font-bold',
    accent: 'bg-sky-500 hover:bg-sky-400 text-white',
  },
  pink: {
    bg: 'bg-pink-500/10 dark:bg-pink-950/30',
    border: 'border-l-4 border-pink-400',
    text: 'text-pink-100',
    author: 'text-pink-300 font-bold',
    accent: 'bg-pink-500 hover:bg-pink-400 text-white',
  },
  lavender: {
    bg: 'bg-purple-500/10 dark:bg-purple-950/30',
    border: 'border-l-4 border-purple-400',
    text: 'text-purple-100',
    author: 'text-purple-300 font-bold',
    accent: 'bg-purple-500 hover:bg-purple-400 text-white',
  },
  gold: {
    bg: 'bg-amber-500/10 dark:bg-amber-950/30',
    border: 'border-l-4 border-amber-400',
    text: 'text-amber-100',
    author: 'text-amber-300 font-bold',
    accent: 'bg-amber-500 hover:bg-amber-400 text-zinc-950',
  },
  neon: {
    bg: 'bg-zinc-900/90 border border-purple-500/40',
    border: 'border-l-4 border-purple-400 shadow-[0_0_15px_rgba(168,85,247,0.25)]',
    text: 'text-zinc-200',
    author: 'text-purple-300 font-bold',
    accent: 'bg-gradient-to-r from-purple-600 to-pink-600 text-white hover:opacity-90',
  },
};

export const GlobalQuoteBox: React.FC<GlobalQuoteBoxProps> = ({
  quotedText = '✨ Welcome to KRISH GROUP RANKING PRO! Reply to any message to quote & reply.',
  quotedAuthor = 'Krish Bot',
  onSendReply,
  defaultTheme = 'blue',
}) => {
  const [theme, setTheme] = useState<QuoteThemeKey>(defaultTheme);
  const [replyText, setReplyText] = useState('');
  const [activeQuote, setActiveQuote] = useState<{ text: string; author: string } | null>({
    text: quotedText,
    author: quotedAuthor,
  });
  const [showEmojis, setShowEmojis] = useState(false);

  const style = THEME_STYLES[theme];

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!replyText.trim()) return;
    onSendReply?.(replyText.trim(), activeQuote || undefined);
    setReplyText('');
  };

  const EMOJI_LIST = ['✨', '💖', '🔥', '🏆', '🎵', '🚀', '⭐', '💎', '🥰', '🎉', '👑', '🛡️'];

  return (
    <div className="glass-panel relative rounded-3xl p-5 space-y-4">
      {/* Theme Selector */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
        <div className="flex items-center gap-2">
          <Quote className="h-4 w-4 text-purple-400" />
          <span className="font-display text-xs font-bold text-white uppercase tracking-wider">
            Global Quote &amp; Reply Composer
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {(['blue', 'pink', 'lavender', 'gold', 'neon'] as QuoteThemeKey[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTheme(t)}
              className={`h-5 w-5 rounded-full border transition-transform ${
                theme === t ? 'scale-110 border-white ring-2 ring-purple-400/50' : 'border-white/20 opacity-70'
              } ${
                t === 'blue'
                  ? 'bg-sky-500'
                  : t === 'pink'
                  ? 'bg-pink-500'
                  : t === 'lavender'
                  ? 'bg-purple-500'
                  : t === 'gold'
                  ? 'bg-amber-400'
                  : 'bg-zinc-900 border-purple-400'
              }`}
              title={`Theme: ${t}`}
            />
          ))}
        </div>
      </div>

      {/* Quote Preview Box */}
      {activeQuote && (
        <div className={`relative rounded-2xl p-4 transition-all ${style.bg} ${style.border}`}>
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <span className={`text-xs ${style.author}`}>{activeQuote.author}</span>
              <p className={`text-xs leading-relaxed ${style.text}`}>&ldquo;{activeQuote.text}&rdquo;</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Quote className="h-6 w-6 text-purple-400/40" />
              <button
                type="button"
                onClick={() => setActiveQuote(null)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-white/10 hover:text-white transition-colors"
                title="Clear Quote"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Message Composer */}
      <form onSubmit={handleSend} className="relative flex items-center gap-2 rounded-2xl bg-white/[0.04] p-1.5 border border-white/10">
        <button
          type="button"
          onClick={() => setShowEmojis(!showEmojis)}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-zinc-400 hover:bg-white/10 hover:text-white transition-colors"
          title="Insert Emoji"
        >
          <Smile className="h-5 w-5 text-amber-400" />
        </button>

        <button
          type="button"
          className="hidden sm:flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-zinc-400 hover:bg-white/10 hover:text-white transition-colors"
          title="Menu Options"
        >
          <Menu className="h-5 w-5 text-sky-400" />
        </button>

        <input
          type="text"
          value={replyText}
          onChange={(e) => setReplyText(e.target.value)}
          placeholder={activeQuote ? `Reply to ${activeQuote.author}…` : 'Type a message or quote reply…'}
          className="flex-1 bg-transparent px-2 py-2 text-xs text-white placeholder-zinc-500 focus:outline-none"
        />

        <button
          type="submit"
          disabled={!replyText.trim()}
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl shadow-lg transition-all disabled:opacity-40 ${style.accent}`}
          title="Send Reply"
        >
          <Send className="h-4 w-4" />
        </button>

        {/* Emoji Picker Popup */}
        {showEmojis && (
          <div className="absolute bottom-14 left-2 z-20 grid grid-cols-4 gap-2 rounded-2xl border border-white/10 bg-zinc-900/95 p-3 shadow-2xl backdrop-blur-md">
            {EMOJI_LIST.map((em) => (
              <button
                key={em}
                type="button"
                onClick={() => {
                  setReplyText((prev) => prev + em);
                  setShowEmojis(false);
                }}
                className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/5 hover:bg-white/20 text-base transition-transform hover:scale-110"
              >
                {em}
              </button>
            ))}
          </div>
        )}
      </form>
    </div>
  );
};
