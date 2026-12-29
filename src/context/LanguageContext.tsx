import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useAuth } from './AuthContext';
import { apiRequest } from '../lib/api';

export type AppLang = 'en' | 'hi';

const STORAGE_KEY = 'krish_ui_lang';

const NAV_LABELS_HI: Record<string, string> = {
  home: 'लाइव लीडरबोर्ड हब',
  groups: 'ग्रुप रैंकिंग',
  users: 'यूज़र रैंकिंग',
  today: 'डेली ड्रॉप (आज)',
  'global-stats': 'ग्लोबल आंकड़े',
  'ai-recaps': 'AI इनसाइट्स',
  pro: 'PRO फीचर्स',
  search: 'खोजें',
  dashboard: 'यूज़र डैशबोर्ड',
  analytics: 'एनालिटिक्स',
  arena: 'KRISH Arena',
  'arena-missions': 'डेली और वीकली मिशन्स',
  'arena-trophies': 'ट्रॉफी और बैज',
  'arena-shop': 'XP वॉल्ट और शॉप',
  'arena-public': 'पब्लिक कार्ड',
  'arena-games': 'मिनी गेम्स',
  'arena-recap': 'Wrapped 2026 & AI',
  'command-center': 'कमांड सेंटर',
  help: 'बोट सेटअप गाइड',
  profile: 'प्रोफ़ाइल और अलर्ट्स',
  admin: 'एडमिन कंट्रोल',
  'owner-panel': 'ओनर पैनल',
};

interface LanguageContextValue {
  lang: AppLang;
  setLang: (next: AppLang) => Promise<void>;
  toggleLang: () => Promise<void>;
  t: (en: string, hi: string) => string;
  navLabel: (key: string, defaultEn: string) => string;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, profile, getIdToken } = useAuth();
  const [lang, setLangState] = useState<AppLang>(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      return saved === 'hi' ? 'hi' : 'en';
    } catch {
      return 'en';
    }
  });

  useEffect(() => {
    if (!user || !profile?.telegramUserId) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await getIdToken();
        if (!token || cancelled) return;
        const res = await apiRequest<{ ok: boolean; language: AppLang }>('/api/user/language', {
          token,
        });
        if (!cancelled && (res.language === 'en' || res.language === 'hi')) {
          setLangState(res.language);
          window.localStorage.setItem(STORAGE_KEY, res.language);
        }
      } catch {
        // Keep local language preference if server sync fails
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, profile?.telegramUserId, getIdToken]);

  const setLang = useCallback(
    async (next: AppLang) => {
      setLangState(next);
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Ignore storage error
      }
      if (user) {
        try {
          const token = await getIdToken();
          if (token) {
            await apiRequest('/api/user/language', {
              method: 'PATCH',
              token,
              body: { language: next },
            });
          }
        } catch {
          // Non-blocking Telegram language sync
        }
      }
    },
    [user, getIdToken]
  );

  const toggleLang = useCallback(async () => {
    await setLang(lang === 'en' ? 'hi' : 'en');
  }, [lang, setLang]);

  const t = useCallback(
    (en: string, hi: string) => (lang === 'hi' ? hi : en),
    [lang]
  );

  const navLabel = useCallback(
    (key: string, defaultEn: string) => (lang === 'hi' && NAV_LABELS_HI[key] ? NAV_LABELS_HI[key] : defaultEn),
    [lang]
  );

  return (
    <LanguageContext.Provider value={{ lang, setLang, toggleLang, t, navLabel }}>
      {children}
    </LanguageContext.Provider>
  );
};

export function useLanguage() {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    throw new Error('useLanguage must be used inside LanguageProvider');
  }
  return ctx;
}
