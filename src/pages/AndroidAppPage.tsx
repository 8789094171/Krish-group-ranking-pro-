import React, { useEffect, useState } from 'react';
import {
  Smartphone,
  Trophy,
  BarChart3,
  Wand2,
  Shield,
  ShieldCheck,
  Gamepad2,
  Music,
  MessageSquare,
  Megaphone,
  UserCheck,
  Settings,
  CheckCircle2,
  AlertCircle,
  ArrowUpRight,
  Terminal,
  Copy,
  Check,
  RefreshCw,
} from 'lucide-react';
import crownAvatar from '../assets/images/krish_avatar_crown_1796667193837.jpg';
import type { RouteKey } from '../components/Layout';

interface AndroidAppPageProps {
  onNavigate: (route: RouteKey) => void;
}

interface HealthCheckSnapshot {
  ok: boolean;
  database: boolean;
  uptimeSeconds: number;
  picWorkAiAvailable: boolean;
  checkedAt: string;
}

const ANDROID_MODULES: Array<{
  title: string;
  subtitle: string;
  route: RouteKey;
  icon: React.ComponentType<{ className?: string }>;
  accentClass: string;
}> = [
  {
    title: 'Ranking',
    subtitle: 'Live daily, weekly, monthly & group XP engines',
    route: 'dashboard',
    icon: Trophy,
    accentClass: 'text-amber-300 bg-amber-400/15 border-amber-400/30',
  },
  {
    title: 'Leaderboard',
    subtitle: 'Global podium, country filters & points tiers',
    route: 'leaderboard',
    icon: BarChart3,
    accentClass: 'text-sky-300 bg-sky-400/15 border-sky-400/30',
  },
  {
    title: 'Group Management',
    subtitle: 'Verified chats, score controls, rules & broadcast',
    route: 'my-groups',
    icon: Shield,
    accentClass: 'text-emerald-300 bg-emerald-400/15 border-emerald-400/30',
  },
  {
    title: 'PIC WORK BOT',
    subtitle: '26 AI Photo Studio Tools, BG Blur, Cartoon, Logo & Convert',
    route: 'pic-work',
    icon: Wand2,
    accentClass: 'text-purple-300 bg-purple-400/15 border-purple-400/30',
  },
  {
    title: 'Group Systems & Tools',
    subtitle: 'Reminders, QR Codes, Translator, Event Logs & Utilities',
    route: 'group-systems',
    icon: Shield,
    accentClass: 'text-amber-300 bg-amber-400/15 border-amber-400/30',
  },
  {
    title: 'Message Tools',
    subtitle: 'Message editor, search, retained logs & auto-reply',
    route: 'message-control',
    icon: MessageSquare,
    accentClass: 'text-purple-300 bg-purple-400/15 border-purple-400/30',
  },
  {
    title: 'Auto Moderation',
    subtitle: 'Anti-spam, anti-link, anti-flood, slowmode & locks',
    route: 'security-center',
    icon: ShieldCheck,
    accentClass: 'text-sky-300 bg-sky-400/15 border-sky-400/30',
  },
  {
    title: 'Tag System',
    subtitle: 'Rate-limited /tagall, /tagadmins & owner tagging',
    route: 'command-center',
    icon: Megaphone,
    accentClass: 'text-amber-300 bg-amber-400/15 border-amber-400/30',
  },
  {
    title: 'Games',
    subtitle: 'Arena missions, /mines, /quiz, /wordgame & XP',
    route: 'arena-games',
    icon: Gamepad2,
    accentClass: 'text-amber-300 bg-amber-400/15 border-amber-400/30',
  },
  {
    title: 'Music',
    subtitle: 'Voice chat music player, tracks & queue control',
    route: 'music',
    icon: Music,
    accentClass: 'text-sky-300 bg-sky-400/15 border-sky-400/30',
  },
  {
    title: 'User Profile',
    subtitle: 'Firebase auth, Telegram link & notification feed',
    route: 'profile',
    icon: UserCheck,
    accentClass: 'text-amber-300 bg-amber-400/15 border-amber-400/30',
  },
  {
    title: 'Admin Panel',
    subtitle: 'Owner controls, broadcasts, logs & system health',
    route: 'admin',
    icon: Terminal,
    accentClass: 'text-purple-300 bg-purple-400/15 border-purple-400/30',
  },
  {
    title: 'Settings',
    subtitle: 'Security preferences, bot config & clone sync',
    route: 'settings',
    icon: Settings,
    accentClass: 'text-zinc-200 bg-white/10 border-white/20',
  },
];

export function AndroidAppPage({ onNavigate }: AndroidAppPageProps) {
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [health, setHealth] = useState<HealthCheckSnapshot | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const checkLiveEndpoints = async () => {
    setChecking(true);
    setHealthError(null);
    try {
      const [hRes, pRes] = await Promise.all([fetch('/api/health'), fetch('/api/picwork/status')]);
      const hJson = await hRes.json();
      const pJson = await pRes.json();
      if (!hRes.ok) throw new Error(hJson?.error || 'Health endpoint error');
      setHealth({
        ok: Boolean(hJson?.ok),
        database: Boolean(hJson?.database?.ok ?? hJson?.ok),
        uptimeSeconds: Number(hJson?.uptimeSeconds || 0),
        picWorkAiAvailable: Boolean(pJson?.aiAvailable),
        checkedAt: new Date().toLocaleTimeString(),
      });
    } catch (err) {
      setHealthError(err instanceof Error ? err.message : 'Unable to reach live Android API.');
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    checkLiveEndpoints();
  }, []);

  const gradleCommand =
    'cd android && KRISH_API_BASE_URL="https://your-domain.run.app" ./gradlew assembleRelease';

  const copyGradle = async () => {
    try {
      await navigator.clipboard.writeText(gradleCommand);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Card */}
      <section className="glass-panel rounded-3xl p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="flex items-start gap-4 max-w-2xl">
          <div className="w-16 h-16 rounded-2xl overflow-hidden border border-amber-400/45 bg-gradient-to-br from-amber-500/20 to-purple-600/20 shrink-0 flex items-center justify-center">
            {!avatarFailed ? (
              <img
                src={crownAvatar}
                alt="KRISH GROUP RANKING PRO Mobile Icon"
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <Smartphone className="w-8 h-8 text-amber-300" />
            )}
          </div>
          <div className="space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-purple-300">
              Android Native Kotlin + Jetpack Compose · v5.3.0
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white">
              KRISH GROUP RANKING PRO Mobile App
            </h1>
            <p className="text-sm text-zinc-300 leading-relaxed">
              Full Kotlin/Material3 Android client (`android/`) synced with Firebase Auth, live Ranking endpoints, 26-tool PIC WORK AI Studio, and Group Systems. Every module below launches the matching live web workspace too.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={checkLiveEndpoints}
            disabled={checking}
            className="min-h-[44px] px-4 py-2.5 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-sm font-semibold text-white inline-flex items-center gap-2 whitespace-nowrap"
          >
            <RefreshCw className={`w-4 h-4 ${checking ? 'animate-spin' : ''}`} />
            Verify Mobile API
          </button>
          <button
            type="button"
            onClick={() => onNavigate('pic-work')}
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-400 to-yellow-300 text-[#07070c] font-bold text-sm inline-flex items-center gap-2 whitespace-nowrap hover:brightness-105 transition"
          >
            <Wand2 className="w-4 h-4" />
            Launch PIC WORK BOT
          </button>
        </div>
      </section>

      {/* Live Mobile API Connectivity */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="glass-card-3d rounded-2xl p-4 flex items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-wider text-zinc-400">REST API Gateway</p>
            <p className="text-base font-bold text-white mt-0.5">
              {health?.ok ? 'Online & Verified' : healthError ? 'Offline / Error' : 'Checking...'}
            </p>
          </div>
          {health?.ok ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          ) : (
            <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />
          )}
        </div>

        <div className="glass-card-3d rounded-2xl p-4 flex items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-wider text-zinc-400">PostgreSQL + Firebase</p>
            <p className="text-base font-bold text-white mt-0.5">
              {health ? (health.database ? 'Connected' : 'Degraded') : 'Verifying...'}
            </p>
          </div>
          <CheckCircle2 className="w-5 h-5 text-sky-400 shrink-0" />
        </div>

        <div className="glass-card-3d rounded-2xl p-4 flex items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-wider text-zinc-400">Server Uptime</p>
            <p className="text-base font-bold text-amber-300 tabular-nums mt-0.5">
              {health ? `${Math.floor(health.uptimeSeconds)}s · Checked ${health.checkedAt}` : '—'}
            </p>
          </div>
          <Smartphone className="w-5 h-5 text-purple-400 shrink-0" />
        </div>
      </section>

      {healthError && (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-sm text-rose-200 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{healthError}</span>
        </div>
      )}

      {/* 12 Main Android Dashboard Modules */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-xl font-bold text-white">
              12-Module Android Main Dashboard
            </h2>
            <p className="text-xs text-zinc-400">
              Identical architecture in Kotlin Compose (`DashboardScreen.kt`) and Web SPA navigation.
            </p>
          </div>
          <span className="text-xs font-mono text-amber-300">com.krish.rankingpro</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {ANDROID_MODULES.map((mod) => {
            const Icon = mod.icon;
            return (
              <button
                key={mod.title}
                type="button"
                onClick={() => onNavigate(mod.route)}
                className="glass-card-3d rounded-2xl p-4 text-left flex flex-col justify-between gap-3 min-h-[126px] group"
              >
                <div className="flex items-center justify-between w-full">
                  <div className={`p-2.5 rounded-xl border ${mod.accentClass}`}>
                    <Icon className="w-5 h-5" />
                  </div>
                  <ArrowUpRight className="w-4 h-4 text-zinc-500 group-hover:text-amber-300 transition" />
                </div>
                <div>
                  <p className="font-display text-base font-bold text-white group-hover:text-amber-200 transition">
                    {mod.title}
                  </p>
                  <p className="text-xs text-zinc-400 line-clamp-2 mt-0.5">{mod.subtitle}</p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Native Android Source & APK Build Guide */}
      <section className="glass-panel rounded-3xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Terminal className="w-5 h-5 text-amber-300" />
            <h2 className="font-display text-lg font-bold text-white">
              Build Native Android Release APK
            </h2>
          </div>
          <span className="text-xs font-mono text-zinc-400">Android SDK 35 · Kotlin 2.0 · Compose</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm text-zinc-300">
          <div className="rounded-2xl border border-white/10 bg-[#08080f]/80 p-4 space-y-1.5">
            <p className="font-semibold text-amber-300">1. Add Firebase Config</p>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Download <code className="text-zinc-200">google-services.json</code> from your Firebase Console (`phonic-insight-401dl`) and place it in <code className="text-zinc-200">android/app/</code>.
            </p>
          </div>
          <div className="rounded-2xl border border-white/10 bg-[#08080f]/80 p-4 space-y-1.5">
            <p className="font-semibold text-purple-300">2. Configure API Endpoint</p>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Pass <code className="text-zinc-200">KRISH_API_BASE_URL</code> during Gradle build so <code className="text-zinc-200">KrishApiClient.kt</code> binds directly to your live production backend.
            </p>
          </div>
          <div className="rounded-2xl border border-white/10 bg-[#08080f]/80 p-4 space-y-1.5">
            <p className="font-semibold text-sky-300">3. Compile Signed APK / AAB</p>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Open <code className="text-zinc-200">android/</code> in Android Studio Ladybug+ or run Gradle CLI below to generate the signed release bundle.
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-amber-400/25 bg-[#07070c] px-4 py-3 flex items-center justify-between gap-3">
          <code className="font-mono text-xs text-amber-200 overflow-x-auto whitespace-nowrap">
            {gradleCommand}
          </code>
          <button
            type="button"
            onClick={copyGradle}
            className="min-h-[36px] px-3 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 shrink-0"
          >
            {copiedCmd ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedCmd ? 'Copied' : 'Copy'}
          </button>
        </div>
      </section>
    </div>
  );
}
