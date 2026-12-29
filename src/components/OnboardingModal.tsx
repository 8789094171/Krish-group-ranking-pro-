import React, { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Flame,
  Sparkles,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import type { RouteKey } from './Layout';
import { useLanguage } from '../context/LanguageContext';

interface OnboardingModalProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (route: RouteKey) => void;
}

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  open,
  onClose,
  onNavigate,
}) => {
  const { lang, setLang, t } = useLanguage();
  const [step, setStep] = useState(0);

  if (!open) return null;

  const steps = [
    {
      icon: Trophy,
      titleEn: 'Global Group & Member Leaderboards',
      titleHi: 'ग्लोबल ग्रुप और मेंबर लीडरबोर्ड',
      descEn:
        'Track live rankings across verified Telegram communities with daily, weekly, monthly, and all-time standings plus real-time rank movement indicators.',
      descHi:
        'वेरिफाइड टेलीग्राम ग्रुप्स और मेंबर्स की डेली, वीकली, मंथली और ऑल-टाइम रैंकिंग लाइव मूवमेंट के साथ देखें।',
      commands: ['/rankings', '/topgroups', '/globalrank', '/users'],
      route: 'leaderboard' as RouteKey,
      ctaEn: 'Open Leaderboards',
      ctaHi: 'लीडरबोर्ड खोलें',
    },
    {
      icon: Sparkles,
      titleEn: 'Verified AI Insights & Daily Drop',
      titleHi: 'वेरिफाइड AI इनसाइट्स और डेली ड्रॉप',
      descEn:
        'Explore Daily Drop historical snapshots, biggest movers, group momentum vs yesterday, and your personal rank comparison against Global #1 grounded 100% in PostgreSQL stats.',
      descHi:
        'डेली ड्रॉप रिपोर्ट, सबसे तेज़ बढ़ने वाले ग्रुप्स और ग्लोबल #1 के साथ आपकी तुलना देखें — 100% असली डेटा पर आधारित।',
      commands: ['/dailydrop', '/aiinsights', '/myanalysis', '/today'],
      route: 'ai-recaps' as RouteKey,
      ctaEn: 'Explore AI Insights',
      ctaHi: 'AI इनसाइट्स देखें',
    },
    {
      icon: Flame,
      titleEn: 'KRISH Arena, Missions & Streak Shield',
      titleHi: 'KRISH Arena, मिशन्स और स्ट्रीक सुरक्षा',
      descEn:
        'Complete daily and weekly missions directly in Telegram or the Arena dashboard, climb seasonal tiers, protect your streak with Streak Freeze, and compare with live rivals.',
      descHi:
        'टेलीग्राम और Arena पर डेली/वीकली मिशन्स पूरे करें, XP कमाएं, Streak Freeze से अपनी स्ट्रीक बचाएं और राइवल्स से मुकाबला करें।',
      commands: ['/arena', '/missions', '/rivals', '/streakfreeze'],
      route: 'arena' as RouteKey,
      ctaEn: 'Enter KRISH Arena',
      ctaHi: 'KRISH Arena में जाएं',
    },
    {
      icon: Users,
      titleEn: 'Group Studio & Wrapped 2026 Story Cards',
      titleHi: 'ग्रुप स्टूडियो और Wrapped 2026 कार्ड्स',
      descEn:
        'Inspect Top 25 group contributors, set daily & weekly group goals, and export 1080x1920 shareable Wrapped 2026 PNG cards for groups and members.',
      descHi:
        'ग्रुप के टॉप 25 मेंबर्स देखें, डेली/वीकली लक्ष्य सेट करें और अपने ग्रुप या पर्सनल Wrapped 2026 1080x1920 PNG कार्ड डाउनलोड करें।',
      commands: ['/wrapped', '/mywrapped', '/userinfo', '/lang hi'],
      route: 'today' as RouteKey,
      ctaEn: 'Open Daily Drop',
      ctaHi: 'डेली ड्रॉप देखें',
    },
  ];

  const current = steps[step];
  const Icon = current.icon;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="KRISH Ecosystem Guide"
    >
      <div className="glass-panel relative w-full max-w-xl rounded-3xl border border-amber-400/30 p-6 sm:p-8 shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-400/35 bg-amber-500/15 text-amber-300">
              <BookOpen className="h-4.5 w-4.5" />
            </div>
            <div>
              <p className="font-mono text-[10px] font-bold tracking-wider text-amber-300 uppercase">
                KRISH GROUP RANKING PRO · {t('QUICK GUIDE', 'त्वरित गाइड')}
              </p>
              <h2 className="font-display text-base font-bold text-white">
                {t('Beginner Walkthrough', 'शुरुआती गाइड')} ({step + 1}/{steps.length})
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setLang(lang === 'en' ? 'hi' : 'en')}
              className="rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 font-mono text-[11px] font-bold text-sky-200 hover:bg-sky-500/20"
            >
              {lang === 'en' ? 'हिंदी में देखें' : 'View in English'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close guide"
              className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="mt-6 space-y-4">
          <div className="flex items-start gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-sky-400/35 bg-sky-500/15 text-sky-300">
              <Icon className="h-6 w-6" />
            </div>
            <div>
              <h3 className="font-display text-xl font-bold text-white">
                {t(current.titleEn, current.titleHi)}
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-300">
                {t(current.descEn, current.descHi)}
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#080f24]/90 p-4">
            <p className="mb-2 font-mono text-[11px] font-bold tracking-wider text-slate-400 uppercase">
              {t('Telegram Bot Commands', 'टेलीग्राम बोट कमांड्स')}
            </p>
            <div className="flex flex-wrap gap-2">
              {current.commands.map((cmd) => (
                <code
                  key={cmd}
                  className="rounded-lg border border-amber-400/25 bg-amber-500/10 px-2.5 py-1 font-mono text-xs font-semibold text-amber-300"
                >
                  {cmd}
                </code>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-2">
            <div className="flex gap-1.5">
              {steps.map((s, idx) => (
                <button
                  key={s.titleEn}
                  type="button"
                  onClick={() => setStep(idx)}
                  aria-label={`Step ${idx + 1}`}
                  className={`h-2 rounded-full transition-all ${
                    idx === step ? 'w-7 bg-amber-400' : 'w-2 bg-slate-600 hover:bg-slate-400'
                  }`}
                />
              ))}
            </div>

            <div className="flex items-center gap-2">
              {step > 0 && (
                <button
                  type="button"
                  onClick={() => setStep((s) => s - 1)}
                  className="glass-btn-secondary rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  {t('Back', 'पीछे')}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onNavigate(current.route);
                  onClose();
                }}
                className="rounded-xl border border-sky-400/35 bg-sky-500/15 px-3.5 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-500/25"
              >
                {t(current.ctaEn, current.ctaHi)}
              </button>
              {step < steps.length - 1 ? (
                <button
                  type="button"
                  onClick={() => setStep((s) => s + 1)}
                  className="glass-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold"
                >
                  {t('Next', 'आगे')}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  className="glass-btn-primary rounded-xl px-4 py-2 text-xs font-bold"
                >
                  {t('Done', 'समाप्त')}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
