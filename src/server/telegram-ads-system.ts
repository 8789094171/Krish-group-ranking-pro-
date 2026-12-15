/**
 * KRISH GROUP RANKING PRO — TELEGRAM ADS & PROMOTION SYSTEM (CORE ENGINE)
 *
 * Production-ready, zero-mock promotion packages, advertisement management,
 * opt-in authorized delivery scheduler, Telegram Stars subscription & campaign
 * billing, and admin controls backed by PostgreSQL (Cloud SQL).
 */

import crypto from 'crypto';
import { and, desc, eq, gte, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { createPool, db } from '../db/index.ts';
import {
  channels,
  groups,
  promoAdvertisements,
  promoBookings,
  promoBusinessProfiles,
  promoCampaigns,
  promoChannelProfiles,
  promoClickEvents,
  promoDeliveryLogs,
  promoMarketplaceListings,
  promoNotificationPrefs,
  promoPackages,
  promoReportsAppeals,
  promoSubscriptions,
  systemSettings,
  telegramStarsPayments,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { getActiveBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import { getPaidMembershipConfig } from './paid-membership.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  isPublicHttpsUrl,
  sendTelegramDocumentBuffer,
  sendTelegramInvoice,
  sendTelegramMediaMessage,
  sendTelegramMessage,
} from './telegram.ts';

// ============================================================
// CONSTANTS & COMMAND SETS
// ============================================================

export const PROMO_CORE_COMMAND_NAMES = new Set<string>([
  // 1. Promotion packages & campaigns
  'promotion',
  'packages',
  'promote',
  'mycampaigns',
  'campaigninfo',
  'promotionhistory',
  'promotionhelp',
  // 2. Advertisement management
  'ads',
  'createad',
  'editad',
  'deletead',
  'pausead',
  'resumead',
  'myads',
  'adstats',
  'adpreview',
  // 4. Subscription plans
  'promoplans',
  'adplans',
  'adnotifications',
  // 5 & 10. Admin control & analytics
  'adsadmin',
  'addpackage',
  'editpackage',
  'removepackage',
  'setadprice',
  'pendingads',
  'approvead',
  'rejectad',
  'allcampaigns',
  'adanalytics',
  'adsettings',
  'adadminstats',
  'revenue',
  'activeadvertisers',
  'topcampaigns',
  'failedcampaigns',
  'exportads',
]);

export const AD_SETTINGS_KEY = 'krish_telegram_ads_settings';

export interface AdsGlobalSettings {
  schedulerEnabled: boolean;
  defaultTimezone: string;
  minIntervalMinutes: number;
  maxRetriesPerDelivery: number;
  monthlyPromoStars: number;
  yearlyPromoStars: number;
  monthlyPromoLabel: string;
  yearlyPromoLabel: string;
  adminContact: string;
  strictSafetyModeration: boolean;
  updatedAt: string;
  updatedBy: string;
}

const DEFAULT_ADS_SETTINGS: AdsGlobalSettings = {
  schedulerEnabled: true,
  defaultTimezone: 'Asia/Kolkata',
  minIntervalMinutes: 30,
  maxRetriesPerDelivery: 3,
  monthlyPromoStars: 0,
  yearlyPromoStars: 0,
  monthlyPromoLabel: 'Configured by Admin',
  yearlyPromoLabel: 'Configured by Admin',
  adminContact: 'the promotion administrator',
  strictSafetyModeration: true,
  updatedAt: new Date().toISOString(),
  updatedBy: 'system',
};

const DEFAULT_PACKAGES = [
  {
    slug: '1k',
    name: '1K+ Audience',
    audienceLabel: '1K+ Audience',
    targetReachMin: 1000,
    description: 'Verified delivery across opted-in Telegram communities reaching 1,000+ audience.',
    priceStars: 0,
    priceLabel: 'Contact Admin',
    durationDays: 3,
    maxPosts: 2,
    sortOrder: 10,
  },
  {
    slug: '5k',
    name: '5K+ Audience',
    audienceLabel: '5K+ Audience',
    targetReachMin: 5000,
    description: 'Scheduled campaign placements across authorized channels reaching 5,000+ audience.',
    priceStars: 0,
    priceLabel: 'Contact Admin',
    durationDays: 7,
    maxPosts: 5,
    sortOrder: 20,
  },
  {
    slug: '10k',
    name: '10K+ Audience',
    audienceLabel: '10K+ Audience',
    targetReachMin: 10000,
    description: 'Multi-slot scheduled promotion across verified destinations reaching 10,000+ audience.',
    priceStars: 0,
    priceLabel: 'Contact Admin',
    durationDays: 14,
    maxPosts: 10,
    sortOrder: 30,
  },
  {
    slug: '20k',
    name: '20K+ Audience',
    audienceLabel: '20K+ Audience',
    targetReachMin: 20000,
    description: 'Priority campaign rotation with transparent delivery and click tracking for 20,000+ audience.',
    priceStars: 0,
    priceLabel: 'Contact Admin',
    durationDays: 21,
    maxPosts: 18,
    sortOrder: 40,
  },
  {
    slug: '50k',
    name: '50K+ Audience',
    audienceLabel: '50K+ Audience',
    targetReachMin: 50000,
    description: 'Full-network authorized promotion across top verified channels reaching 50,000+ audience.',
    priceStars: 0,
    priceLabel: 'Contact Admin',
    durationDays: 30,
    maxPosts: 35,
    sortOrder: 50,
  },
] as const;

let tablesEnsuredPromise: Promise<void> | null = null;
let adsSchedulerTimer: ReturnType<typeof setInterval> | null = null;
let adsTickInFlight = false;

// ============================================================
// DATABASE INITIALIZATION (ADDITIVE & IDEMPOTENT)
// ============================================================

export async function ensurePromoAdsTables(): Promise<void> {
  if (!tablesEnsuredPromise) {
    tablesEnsuredPromise = (async () => {
      const pool = createPool();
      let exists = false;
      try {
        await pool.query('SELECT 1 FROM promo_packages LIMIT 1');
        await pool.query('SELECT 1 FROM promo_notification_prefs LIMIT 1');
        exists = true;
      } catch {
        exists = false;
      }

      if (!exists) {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS promo_packages (
            id SERIAL PRIMARY KEY,
            slug TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            audience_label TEXT NOT NULL,
            target_reach_min INTEGER NOT NULL DEFAULT 1000,
            description TEXT NOT NULL DEFAULT '',
            price_stars INTEGER NOT NULL DEFAULT 0,
            price_label TEXT NOT NULL DEFAULT 'Contact Admin',
            duration_days INTEGER NOT NULL DEFAULT 7,
            max_posts INTEGER NOT NULL DEFAULT 3,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            sort_order INTEGER NOT NULL DEFAULT 10,
            updated_by TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_promo_packages_active_sort ON promo_packages (is_active, sort_order);

          CREATE TABLE IF NOT EXISTS promo_advertisements (
            id SERIAL PRIMARY KEY,
            advertiser_telegram_id TEXT NOT NULL,
            advertiser_username TEXT,
            title TEXT NOT NULL,
            media_type TEXT NOT NULL DEFAULT 'text',
            body_text TEXT NOT NULL DEFAULT '',
            media_file_id TEXT,
            media_url TEXT,
            website_url TEXT,
            telegram_link TEXT,
            template_style TEXT NOT NULL DEFAULT 'standard',
            watermark_text TEXT,
            category TEXT NOT NULL DEFAULT 'General',
            status TEXT NOT NULL DEFAULT 'pending_review',
            safety_score INTEGER NOT NULL DEFAULT 100,
            safety_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
            rejection_reason TEXT,
            reviewed_by TEXT,
            reviewed_at TIMESTAMPTZ,
            tracking_code TEXT NOT NULL UNIQUE,
            click_count INTEGER NOT NULL DEFAULT 0,
            conversion_count INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_promo_ads_advertiser ON promo_advertisements (advertiser_telegram_id, created_at);
          CREATE INDEX IF NOT EXISTS idx_promo_ads_status ON promo_advertisements (status, created_at);

          CREATE TABLE IF NOT EXISTS promo_campaigns (
            id SERIAL PRIMARY KEY,
            ad_id INTEGER NOT NULL REFERENCES promo_advertisements(id) ON DELETE CASCADE,
            package_id INTEGER REFERENCES promo_packages(id) ON DELETE SET NULL,
            advertiser_telegram_id TEXT NOT NULL,
            title TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending_approval',
            target_destination_type TEXT NOT NULL DEFAULT 'channels',
            target_chat_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
            interval_minutes INTEGER NOT NULL DEFAULT 360,
            timezone TEXT NOT NULL DEFAULT 'UTC',
            start_at TIMESTAMPTZ,
            end_at TIMESTAMPTZ,
            next_run_at TIMESTAMPTZ,
            last_run_at TIMESTAMPTZ,
            max_deliveries INTEGER NOT NULL DEFAULT 10,
            delivered_count INTEGER NOT NULL DEFAULT 0,
            failed_count INTEGER NOT NULL DEFAULT 0,
            skipped_count INTEGER NOT NULL DEFAULT 0,
            verified_reach_total INTEGER NOT NULL DEFAULT 0,
            click_count INTEGER NOT NULL DEFAULT 0,
            conversion_count INTEGER NOT NULL DEFAULT 0,
            payment_status TEXT NOT NULL DEFAULT 'unpaid',
            payment_payload TEXT,
            stars_paid INTEGER NOT NULL DEFAULT 0,
            approved_by TEXT,
            approved_at TIMESTAMPTZ,
            rejection_reason TEXT,
            dedupe_key TEXT UNIQUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_promo_campaigns_advertiser ON promo_campaigns (advertiser_telegram_id, created_at);
          CREATE INDEX IF NOT EXISTS idx_promo_campaigns_status_next ON promo_campaigns (status, next_run_at);

          CREATE TABLE IF NOT EXISTS promo_delivery_logs (
            id SERIAL PRIMARY KEY,
            campaign_id INTEGER NOT NULL REFERENCES promo_campaigns(id) ON DELETE CASCADE,
            ad_id INTEGER NOT NULL REFERENCES promo_advertisements(id) ON DELETE CASCADE,
            destination_type TEXT NOT NULL DEFAULT 'channel',
            telegram_chat_id TEXT NOT NULL,
            destination_title TEXT NOT NULL DEFAULT 'Authorized Destination',
            audience_snapshot INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'sent',
            telegram_message_id INTEGER,
            error_code INTEGER,
            error_message TEXT,
            content_hash TEXT NOT NULL,
            attempt INTEGER NOT NULL DEFAULT 1,
            delivered_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_promo_delivery_campaign ON promo_delivery_logs (campaign_id, created_at);
          CREATE INDEX IF NOT EXISTS idx_promo_delivery_dedupe ON promo_delivery_logs (campaign_id, telegram_chat_id, content_hash);

          CREATE TABLE IF NOT EXISTS promo_subscriptions (
            id SERIAL PRIMARY KEY,
            telegram_user_id TEXT NOT NULL UNIQUE,
            username TEXT,
            plan_tier TEXT NOT NULL DEFAULT 'free',
            status TEXT NOT NULL DEFAULT 'active',
            max_active_campaigns INTEGER NOT NULL DEFAULT 1,
            max_scheduled_posts_per_day INTEGER NOT NULL DEFAULT 2,
            stars_paid INTEGER NOT NULL DEFAULT 0,
            payment_payload TEXT,
            telegram_charge_id TEXT,
            started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ,
            expiry_reminder_sent_at TIMESTAMPTZ,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_promo_subs_status_exp ON promo_subscriptions (status, expires_at);

          CREATE TABLE IF NOT EXISTS promo_marketplace_listings (
            id SERIAL PRIMARY KEY,
            listing_type TEXT NOT NULL DEFAULT 'sell_placement',
            owner_telegram_id TEXT NOT NULL,
            owner_username TEXT,
            channel_chat_id TEXT,
            title TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'General',
            description TEXT NOT NULL DEFAULT '',
            audience_count INTEGER NOT NULL DEFAULT 0,
            price_stars INTEGER NOT NULL DEFAULT 0,
            price_label TEXT NOT NULL DEFAULT 'Negotiable',
            ad_id INTEGER REFERENCES promo_advertisements(id) ON DELETE SET NULL,
            status TEXT NOT NULL DEFAULT 'open',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_promo_market_status_cat ON promo_marketplace_listings (status, category, created_at);
          CREATE INDEX IF NOT EXISTS idx_promo_market_owner ON promo_marketplace_listings (owner_telegram_id);

          CREATE TABLE IF NOT EXISTS promo_channel_profiles (
            id SERIAL PRIMARY KEY,
            channel_id INTEGER NOT NULL UNIQUE REFERENCES channels(id) ON DELETE CASCADE,
            telegram_chat_id TEXT NOT NULL UNIQUE,
            owner_telegram_id TEXT,
            category TEXT NOT NULL DEFAULT 'General',
            ad_slots_available INTEGER NOT NULL DEFAULT 3,
            slot_price_stars INTEGER NOT NULL DEFAULT 0,
            slot_price_label TEXT NOT NULL DEFAULT 'Contact Owner',
            accepts_promos BOOLEAN NOT NULL DEFAULT TRUE,
            is_verified_for_ads BOOLEAN NOT NULL DEFAULT FALSE,
            verified_by TEXT,
            verified_at TIMESTAMPTZ,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_promo_channel_verified ON promo_channel_profiles (is_verified_for_ads, accepts_promos);

          CREATE TABLE IF NOT EXISTS promo_bookings (
            id SERIAL PRIMARY KEY,
            channel_chat_id TEXT NOT NULL,
            channel_title TEXT NOT NULL DEFAULT 'Channel',
            channel_owner_telegram_id TEXT,
            advertiser_telegram_id TEXT NOT NULL,
            advertiser_username TEXT,
            ad_id INTEGER REFERENCES promo_advertisements(id) ON DELETE SET NULL,
            slot_date TEXT NOT NULL,
            slot_time TEXT NOT NULL DEFAULT '18:00',
            timezone TEXT NOT NULL DEFAULT 'UTC',
            price_stars INTEGER NOT NULL DEFAULT 0,
            notes TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'pending_owner',
            payment_status TEXT NOT NULL DEFAULT 'unpaid',
            payment_payload TEXT,
            owner_response_note TEXT,
            approved_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_promo_bookings_advertiser ON promo_bookings (advertiser_telegram_id, created_at);
          CREATE INDEX IF NOT EXISTS idx_promo_bookings_channel_date ON promo_bookings (channel_chat_id, slot_date);

          CREATE TABLE IF NOT EXISTS promo_click_events (
            id SERIAL PRIMARY KEY,
            ad_id INTEGER NOT NULL REFERENCES promo_advertisements(id) ON DELETE CASCADE,
            campaign_id INTEGER REFERENCES promo_campaigns(id) ON DELETE SET NULL,
            tracking_code TEXT NOT NULL,
            event_type TEXT NOT NULL DEFAULT 'click',
            visitor_hash TEXT NOT NULL,
            referrer TEXT,
            conversion_value NUMERIC(12, 2) DEFAULT '0',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_promo_clicks_ad_type ON promo_click_events (ad_id, event_type, created_at);
          CREATE INDEX IF NOT EXISTS idx_promo_clicks_code ON promo_click_events (tracking_code);

          CREATE TABLE IF NOT EXISTS promo_reports_appeals (
            id SERIAL PRIMARY KEY,
            record_type TEXT NOT NULL DEFAULT 'report',
            ad_id INTEGER REFERENCES promo_advertisements(id) ON DELETE SET NULL,
            target_telegram_user_id TEXT,
            reporter_telegram_user_id TEXT NOT NULL,
            reason TEXT NOT NULL,
            details TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'open',
            reviewed_by TEXT,
            review_notes TEXT,
            reviewed_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_promo_reports_status ON promo_reports_appeals (record_type, status, created_at);

          CREATE TABLE IF NOT EXISTS promo_business_profiles (
            telegram_user_id TEXT PRIMARY KEY,
            business_name TEXT NOT NULL DEFAULT '',
            tagline TEXT NOT NULL DEFAULT '',
            website_url TEXT,
            contact_handle TEXT,
            brand_color TEXT NOT NULL DEFAULT '#D97706',
            watermark_text TEXT NOT NULL DEFAULT 'KRISH PROMO',
            logo_url TEXT,
            is_blocked BOOLEAN NOT NULL DEFAULT FALSE,
            block_reason TEXT,
            blocked_by TEXT,
            blocked_at TIMESTAMPTZ,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );

          CREATE TABLE IF NOT EXISTS promo_notification_prefs (
            telegram_user_id TEXT PRIMARY KEY,
            campaign_approval BOOLEAN NOT NULL DEFAULT TRUE,
            booking_updates BOOLEAN NOT NULL DEFAULT TRUE,
            payment_alerts BOOLEAN NOT NULL DEFAULT TRUE,
            completion_reports BOOLEAN NOT NULL DEFAULT TRUE,
            failure_alerts BOOLEAN NOT NULL DEFAULT TRUE,
            expiry_reminders BOOLEAN NOT NULL DEFAULT TRUE,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
        `);
      }

      // Seed the 5 genuine promotion packages idempotently if table is empty
      const existingPkgs = await db.select({ id: promoPackages.id }).from(promoPackages).limit(1);
      if (existingPkgs.length === 0) {
        for (const pkg of DEFAULT_PACKAGES) {
          await db
            .insert(promoPackages)
            .values({
              ...pkg,
              isActive: true,
              updatedBy: 'system',
            })
            .onConflictDoNothing();
        }
      }
    })().catch((err) => {
      tablesEnsuredPromise = null;
      throw err;
    });
  }
  await tablesEnsuredPromise;
}

// ============================================================
// HELPERS: AUTH, SETTINGS, SAFETY, TRACKING, NOTIFICATIONS
// ============================================================

export async function isAdsAdminOrOwner(userId: number | string | undefined): Promise<boolean> {
  if (!userId) return false;
  const numeric = Number(userId);
  if (!Number.isFinite(numeric)) return false;
  const activeCtx = getActiveBotContext();
  if (activeCtx?.ownerTelegramId && activeCtx.ownerTelegramId.trim() === String(userId).trim()) {
    return true;
  }
  if (await isBotOwner(numeric).catch(() => false)) return true;
  const authRes = await isAuthorizedTelegramAdmin(numeric).catch(() => ({ authorized: false }));
  if (authRes?.authorized === true) return true;
  return false;
}

export async function getAdsGlobalSettings(): Promise<AdsGlobalSettings> {
  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, AD_SETTINGS_KEY))
      .limit(1);
    const val = (row?.settingValue && typeof row.settingValue === 'object' ? row.settingValue : {}) as Partial<AdsGlobalSettings>;
    return {
      ...DEFAULT_ADS_SETTINGS,
      ...val,
    };
  } catch {
    return { ...DEFAULT_ADS_SETTINGS };
  }
}

export async function saveAdsGlobalSettings(
  patch: Partial<AdsGlobalSettings>,
  updatedBy: string
): Promise<AdsGlobalSettings> {
  const current = await getAdsGlobalSettings();
  const next: AdsGlobalSettings = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
    updatedBy,
  };
  await db
    .insert(systemSettings)
    .values({
      settingKey: AD_SETTINGS_KEY,
      settingValue: next as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: next as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      },
    });
  return next;
}

export function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function sanitizeHttpsUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^@[a-zA-Z0-9_]{4,32}$/.test(trimmed)) {
    return `https://t.me/${trimmed.slice(1)}`;
  }
  if (!isPublicHttpsUrl(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Automated Ad Quality & Safety screening for scams, misleading claims,
 * impersonation, and prohibited promotional content.
 */
export function screenAdContent(title: string, bodyText: string, links: Array<string | null | undefined>): {
  score: number;
  flags: string[];
  autoBlock: boolean;
} {
  const combined = `${title}\n${bodyText}\n${links.filter(Boolean).join(' ')}`;
  const flags: string[] = [];

  const rules: Array<{ label: string; regex: RegExp; penalty: number; severe?: boolean }> = [
    {
      label: 'guaranteed_profit_claim',
      regex: /\b(100%\s*guaranteed\s*(profit|return|income|win)|double\s*your\s*(money|crypto|btc|usdt)|risk[-\s]*free\s*profit|get\s*rich\s*quick)\b/i,
      penalty: 45,
      severe: true,
    },
    {
      label: 'fake_growth_or_bots',
      regex: /\b(buy\s*fake\s*members|guaranteed\s*\d+k?\s*(fake\s*)?(subscribers|members)|bot\s*members\s*panel|mass\s*dm\s*spam)\b/i,
      penalty: 50,
      severe: true,
    },
    {
      label: 'credential_or_phishing_lure',
      regex: /\b(send\s*your\s*(otp|seed\s*phrase|private\s*key|password)|official\s*telegram\s*support\s*verify|claim\s*free\s*airdrop\s*connect\s*wallet)\b/i,
      penalty: 60,
      severe: true,
    },
    {
      label: 'impersonation_pattern',
      regex: /\b(official\s*(telegram|admin|bank|government)\s*notice|urgent\s*account\s*suspension)\b/i,
      penalty: 40,
      severe: true,
    },
    {
      label: 'excessive_caps_or_urgency',
      regex: /\b(ACT\s+NOW\s+OR\s+LOSE|LAST\s+CHANCE\s+FOREVER|FREE\s+MONEY\s+NOW)\b/,
      penalty: 15,
    },
  ];

  let score = 100;
  let autoBlock = false;
  for (const rule of rules) {
    if (rule.regex.test(combined)) {
      flags.push(rule.label);
      score -= rule.penalty;
      if (rule.severe) autoBlock = true;
    }
  }
  return {
    score: Math.max(0, score),
    flags,
    autoBlock,
  };
}

export async function isAdvertiserBlocked(telegramUserId: string): Promise<{ blocked: boolean; reason: string | null }> {
  const [prof] = await db
    .select({ isBlocked: promoBusinessProfiles.isBlocked, blockReason: promoBusinessProfiles.blockReason })
    .from(promoBusinessProfiles)
    .where(eq(promoBusinessProfiles.telegramUserId, telegramUserId))
    .limit(1);
  return {
    blocked: Boolean(prof?.isBlocked),
    reason: prof?.blockReason || null,
  };
}

export type PromoNotificationKind =
  | 'campaignApproval'
  | 'bookingUpdates'
  | 'paymentAlerts'
  | 'completionReports'
  | 'failureAlerts'
  | 'expiryReminders';

export async function sendPromoNotification(params: {
  telegramUserId: string;
  kind: PromoNotificationKind;
  text: string;
}): Promise<boolean> {
  try {
    const [prefs] = await db
      .select()
      .from(promoNotificationPrefs)
      .where(eq(promoNotificationPrefs.telegramUserId, params.telegramUserId))
      .limit(1);
    if (prefs && prefs[params.kind] === false) {
      return false;
    }
    const res = await sendTelegramMessage({
      chatId: params.telegramUserId,
      parseMode: 'HTML',
      text: params.text,
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function getPublicAppBaseUrl(): string {
  const raw =
    process.env.APP_URL?.trim() ||
    process.env.PUBLIC_APP_URL?.trim() ||
    process.env.RENDER_EXTERNAL_URL?.trim() ||
    '';
  if (raw && /^https?:\/\//i.test(raw)) {
    return raw.replace(/\/+$/, '');
  }
  return '';
}

export function buildAdTrackingUrl(trackingCode: string, fallbackUrl?: string | null): string | null {
  const base = getPublicAppBaseUrl();
  if (base && fallbackUrl) {
    return `${base}/r/ad/${encodeURIComponent(trackingCode)}`;
  }
  return fallbackUrl || null;
}

export function formatAdMessageHtml(ad: typeof promoAdvertisements.$inferSelect): string {
  const safeTitle = escapeHtml(ad.title);
  const safeBody = escapeHtml(ad.bodyText);
  const watermark = ad.watermarkText ? `\n<i>✨ ${escapeHtml(ad.watermarkText)}</i>` : '';
  const links: string[] = [];
  if (ad.websiteUrl) links.push(`🌐 <a href="${escapeHtml(ad.websiteUrl)}">Visit Website</a>`);
  if (ad.telegramLink) links.push(`📣 <a href="${escapeHtml(ad.telegramLink)}">Open Telegram</a>`);
  const linkBlock = links.length > 0 ? `\n\n${links.join('  •  ')}` : '';

  switch (ad.templateStyle) {
    case 'luxury':
      return (
        `👑 <b>━━━ FEATURED SPONSOR ━━━</b>\n` +
        `╭━━━━━━━━━━━━━━━━━━╮\n` +
        `✨ <b>${safeTitle}</b>\n` +
        `╰━━━━━━━━━━━━━━━━━━╯\n\n` +
        `${safeBody}${linkBlock}\n` +
        `━━━━━━━━━━━━━━━━━━` +
        watermark
      );
    case 'kawaii':
      return (
        `🌸✨ <b>${safeTitle}</b> ✨🌸\n` +
        `｡･:*:･ﾟ★,｡･:*:･ﾟ☆\n\n` +
        `${safeBody}${linkBlock}\n\n` +
        `🎀 <i>Sponsored Promotion</i>` +
        watermark
      );
    case 'business':
      return (
        `💼 <b>SPONSORED ANNOUNCEMENT</b>\n` +
        `<b>${safeTitle}</b>\n` +
        `────────────────────\n` +
        `${safeBody}${linkBlock}\n` +
        `────────────────────\n` +
        `📊 <i>Category: ${escapeHtml(ad.category)}</i>` +
        watermark
      );
    default:
      return (
        `📢 <b>${safeTitle}</b>\n\n` +
        `${safeBody}${linkBlock}\n\n` +
        `🛡️ <i>Admin-Approved Promotion</i>` +
        watermark
      );
  }
}

export function buildAdInlineButtons(ad: typeof promoAdvertisements.$inferSelect) {
  const row: Array<{ text: string; url: string }> = [];
  const webHref = buildAdTrackingUrl(ad.trackingCode, ad.websiteUrl);
  if (webHref && isPublicHttpsUrl(webHref)) {
    row.push({ text: '🌐 Open Link', url: webHref });
  }
  const tgHref = ad.telegramLink && isPublicHttpsUrl(ad.telegramLink) ? ad.telegramLink : null;
  if (tgHref) {
    row.push({ text: '📣 Join on Telegram', url: tgHref });
  }
  return row.length > 0 ? { inline_keyboard: [row] } : undefined;
}

export async function getEffectivePromoSubscription(telegramUserId: string) {
  const [sub] = await db
    .select()
    .from(promoSubscriptions)
    .where(eq(promoSubscriptions.telegramUserId, telegramUserId))
    .limit(1);

  const now = new Date();
  if (sub && sub.planTier !== 'free' && sub.expiresAt && sub.expiresAt <= now) {
    await db
      .update(promoSubscriptions)
      .set({ status: 'expired', updatedAt: now })
      .where(eq(promoSubscriptions.id, sub.id));
    return {
      planTier: 'free' as const,
      status: 'expired' as const,
      maxActiveCampaigns: 1,
      maxScheduledPostsPerDay: 2,
      expiresAt: sub.expiresAt,
      starsPaid: sub.starsPaid,
    };
  }
  if (!sub) {
    return {
      planTier: 'free' as const,
      status: 'active' as const,
      maxActiveCampaigns: 1,
      maxScheduledPostsPerDay: 2,
      expiresAt: null as Date | null,
      starsPaid: 0,
    };
  }
  return {
    planTier: sub.planTier as 'free' | 'monthly' | 'yearly',
    status: sub.status as 'active' | 'expired' | 'pending',
    maxActiveCampaigns: sub.maxActiveCampaigns,
    maxScheduledPostsPerDay: sub.maxScheduledPostsPerDay,
    expiresAt: sub.expiresAt,
    starsPaid: sub.starsPaid,
  };
}

export async function getPromoPricingSummary() {
  const [settings, paidCfg] = await Promise.all([
    getAdsGlobalSettings(),
    getPaidMembershipConfig().catch(() => null),
  ]);
  const monthlyStars = settings.monthlyPromoStars > 0 ? settings.monthlyPromoStars : (paidCfg?.monthlyStars ?? 0);
  const yearlyStars = settings.yearlyPromoStars > 0 ? settings.yearlyPromoStars : (paidCfg?.yearlyStars ?? 0);
  return {
    monthlyStars,
    yearlyStars,
    monthlyDays: paidCfg?.monthlyDays ?? 30,
    yearlyDays: paidCfg?.yearlyDays ?? 365,
    monthlyLabel: monthlyStars > 0 ? `${monthlyStars} ⭐ / ${paidCfg?.monthlyDays ?? 30} days` : settings.monthlyPromoLabel,
    yearlyLabel: yearlyStars > 0 ? `${yearlyStars} ⭐ / ${paidCfg?.yearlyDays ?? 365} days` : settings.yearlyPromoLabel,
    adminContact: settings.adminContact,
  };
}

// ============================================================
// TELEGRAM STARS PAYMENT ACTIVATION (CALLED ON CONFIRMED PAYMENT ONLY)
// ============================================================

export async function activatePromoPaymentOnConfirmedStars(params: {
  invoicePayload: string;
  telegramUserId: string;
  username?: string | null;
  starsAmount: number;
  telegramPaymentChargeId: string;
}): Promise<{ handled: boolean; summary: string }> {
  await ensurePromoAdsTables();
  const payload = params.invoicePayload;
  const now = new Date();

  // 1. Promotion Subscription (Monthly or Yearly)
  if (payload.startsWith('krish_ads_sub_')) {
    const isYearly = payload.startsWith('krish_ads_sub_yearly_');
    const pricing = await getPromoPricingSummary();
    const days = isYearly ? pricing.yearlyDays : pricing.monthlyDays;
    const planTier = isYearly ? 'yearly' : 'monthly';
    const maxActiveCampaigns = isYearly ? 20 : 5;
    const maxScheduledPostsPerDay = isYearly ? 30 : 10;

    // Idempotency check against duplicate charge IDs
    const [existing] = await db
      .select()
      .from(promoSubscriptions)
      .where(eq(promoSubscriptions.telegramChargeId, params.telegramPaymentChargeId))
      .limit(1);
    if (existing) {
      return {
        handled: true,
        summary: `• Promotion Plan: <b>${planTier.toUpperCase()}</b> (already recorded)`,
      };
    }

    const expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
    await db
      .insert(promoSubscriptions)
      .values({
        telegramUserId: params.telegramUserId,
        username: params.username || null,
        planTier,
        status: 'active',
        maxActiveCampaigns,
        maxScheduledPostsPerDay,
        starsPaid: params.starsAmount,
        paymentPayload: payload,
        telegramChargeId: params.telegramPaymentChargeId,
        startedAt: now,
        expiresAt,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: promoSubscriptions.telegramUserId,
        set: {
          username: params.username || null,
          planTier,
          status: 'active',
          maxActiveCampaigns,
          maxScheduledPostsPerDay,
          starsPaid: sql`${promoSubscriptions.starsPaid} + ${params.starsAmount}`,
          paymentPayload: payload,
          telegramChargeId: params.telegramPaymentChargeId,
          startedAt: now,
          expiresAt,
          expiryReminderSentAt: null,
          updatedAt: now,
        },
      });

    await sendPromoNotification({
      telegramUserId: params.telegramUserId,
      kind: 'paymentAlerts',
      text:
        `💳 <b>PROMOTION SUBSCRIPTION ACTIVATED</b>\n\n` +
        `• Plan: <b>${planTier.toUpperCase()} Promotion Plan</b>\n` +
        `• Stars Confirmed: <b>${params.starsAmount} ⭐</b>\n` +
        `• Active Campaigns Limit: <b>${maxActiveCampaigns}</b>\n` +
        `• Valid Until: <code>${expiresAt.toUTCString()}</code>`,
    });

    return {
      handled: true,
      summary: `• Promotion Plan: <b>${planTier.toUpperCase()}</b> (Active until ${expiresAt.toUTCString()})`,
    };
  }

  // 2. Campaign Package Payment
  const campMatch = /^krish_ads_camp_(\d+)_/.exec(payload);
  if (campMatch) {
    const campaignId = Number(campMatch[1]);
    const [camp] = await db
      .select()
      .from(promoCampaigns)
      .where(eq(promoCampaigns.id, campaignId))
      .limit(1);
    if (!camp) {
      return { handled: true, summary: `• Campaign #${campaignId} payment recorded.` };
    }
    if (camp.paymentStatus === 'paid') {
      return { handled: true, summary: `• Campaign #${campaignId} already marked paid.` };
    }

    await db
      .update(promoCampaigns)
      .set({
        paymentStatus: 'paid',
        starsPaid: params.starsAmount,
        paymentPayload: payload,
        updatedAt: now,
      })
      .where(eq(promoCampaigns.id, campaignId));

    await sendPromoNotification({
      telegramUserId: camp.advertiserTelegramId,
      kind: 'paymentAlerts',
      text:
        `💳 <b>CAMPAIGN PAYMENT CONFIRMED</b>\n\n` +
        `• Campaign: <b>#${camp.id} — ${escapeHtml(camp.title)}</b>\n` +
        `• Stars Confirmed: <b>${params.starsAmount} ⭐</b>\n` +
        `• Status: <b>${escapeHtml(camp.status)}</b> (awaiting admin approval if pending)`,
    });

    return {
      handled: true,
      summary: `• Campaign #${camp.id} paid (<b>${params.starsAmount} ⭐</b>)`,
    };
  }

  // 3. Booking Slot Payment
  const bookMatch = /^krish_ads_book_(\d+)_/.exec(payload);
  if (bookMatch) {
    const bookingId = Number(bookMatch[1]);
    await db
      .update(promoBookings)
      .set({
        paymentStatus: 'paid',
        paymentPayload: payload,
        updatedAt: now,
      })
      .where(eq(promoBookings.id, bookingId));

    return {
      handled: true,
      summary: `• Booking #${bookingId} paid (<b>${params.starsAmount} ⭐</b>)`,
    };
  }

  return { handled: false, summary: '' };
}

export async function createPromoStarsInvoice(params: {
  chatId: number | string;
  telegramUserId: string;
  username?: string | null;
  starsAmount: number;
  title: string;
  description: string;
  payloadPrefix: string;
  replyToMessageId?: number;
}) {
  const safeStars = Math.max(1, Math.min(50_000, Math.round(params.starsAmount)));
  const payload = `${params.payloadPrefix}_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
  const cleanTitle = params.title.trim().slice(0, 32);

  const [record] = await db
    .insert(telegramStarsPayments)
    .values({
      invoicePayload: payload,
      telegramUserId: params.telegramUserId,
      telegramUsername: params.username || null,
      chatId: String(params.chatId),
      starsAmount: safeStars,
      currency: 'XTR',
      title: cleanTitle,
      status: 'pending',
    })
    .returning();

  const sent = await sendTelegramInvoice({
    chatId: params.chatId,
    title: cleanTitle,
    description: params.description.slice(0, 255),
    payload,
    starsAmount: safeStars,
    replyToMessageId: params.replyToMessageId,
  });

  if (!sent.ok) {
    await db
      .update(telegramStarsPayments)
      .set({ status: 'failed' })
      .where(eq(telegramStarsPayments.id, record.id));
    return { ok: false as const, error: sent.error, payload };
  }

  return { ok: true as const, payload, messageId: sent.messageId, paymentId: record.id };
}

// ============================================================
// AUTHORIZED OPT-IN AUTO PROMOTION DELIVERY ENGINE
// ============================================================

export interface AuthorizedDeliveryTarget {
  destinationType: 'channel' | 'group';
  telegramChatId: string;
  title: string;
  audienceCount: number;
}

async function resolveAuthorizedTargetsForCampaign(
  camp: typeof promoCampaigns.$inferSelect
): Promise<AuthorizedDeliveryTarget[]> {
  const targets: AuthorizedDeliveryTarget[] = [];
  const selectedIds = Array.isArray(camp.targetChatIds) ? camp.targetChatIds.map(String) : [];

  // 1. Authorized Channels (explicitly authorized + active + bot canPostMessages + acceptsPromos)
  if (
    camp.targetDestinationType === 'channels' ||
    camp.targetDestinationType === 'both' ||
    camp.targetDestinationType === 'selected'
  ) {
    const chRows = await db
      .select({
        telegramChatId: channels.telegramChatId,
        title: channels.title,
        memberCount: channels.memberCount,
        isActive: channels.isActive,
        isAuthorized: channels.isAuthorized,
        canPostMessages: channels.canPostMessages,
        acceptsPromos: promoChannelProfiles.acceptsPromos,
      })
      .from(channels)
      .leftJoin(promoChannelProfiles, eq(promoChannelProfiles.channelId, channels.id))
      .where(
        and(
          eq(channels.isActive, true),
          eq(channels.isAuthorized, true),
          eq(channels.canPostMessages, true)
        )
      )
      .limit(100);

    for (const c of chRows) {
      if (c.acceptsPromos === false) continue;
      if (camp.targetDestinationType === 'selected' && selectedIds.length > 0 && !selectedIds.includes(c.telegramChatId)) {
        continue;
      }
      targets.push({
        destinationType: 'channel',
        telegramChatId: c.telegramChatId,
        title: c.title,
        audienceCount: c.memberCount || 0,
      });
    }
  }

  // 2. Authorized Opt-In Groups (explicitly active + bot administrator + not opted out)
  if (
    camp.targetDestinationType === 'groups' ||
    camp.targetDestinationType === 'both' ||
    camp.targetDestinationType === 'selected'
  ) {
    const [prefSetting] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, 'auto_promo_pro_group_prefs'))
      .limit(1);
    const groupPrefs = (prefSetting?.settingValue && typeof prefSetting.settingValue === 'object'
      ? prefSetting.settingValue
      : {}) as Record<string, { promoOptOut?: boolean }>;

    const grpRows = await db
      .select({
        id: groups.id,
        telegramChatId: groups.telegramChatId,
        title: groups.title,
        memberCount: groups.memberCount,
      })
      .from(groups)
      .where(and(eq(groups.isActive, true), eq(groups.botStatus, 'administrator')))
      .limit(100);

    for (const g of grpRows) {
      if (groupPrefs[String(g.id)]?.promoOptOut) continue;
      if (camp.targetDestinationType === 'selected' && selectedIds.length > 0 && !selectedIds.includes(g.telegramChatId)) {
        continue;
      }
      targets.push({
        destinationType: 'group',
        telegramChatId: g.telegramChatId,
        title: g.title,
        audienceCount: g.memberCount || 0,
      });
    }
  }

  return targets;
}

export async function executeCampaignDeliveryPass(campaignId: number): Promise<{
  ok: boolean;
  sent: number;
  failed: number;
  skipped: number;
  reachAdded: number;
  reason?: string;
}> {
  await ensurePromoAdsTables();
  const [camp] = await db
    .select()
    .from(promoCampaigns)
    .where(eq(promoCampaigns.id, campaignId))
    .limit(1);

  if (!camp) return { ok: false, sent: 0, failed: 0, skipped: 0, reachAdded: 0, reason: 'campaign_not_found' };
  if (camp.status !== 'active') {
    return { ok: false, sent: 0, failed: 0, skipped: 0, reachAdded: 0, reason: `campaign_status_${camp.status}` };
  }

  const [ad] = await db
    .select()
    .from(promoAdvertisements)
    .where(eq(promoAdvertisements.id, camp.adId))
    .limit(1);

  if (!ad || ad.status !== 'approved') {
    return { ok: false, sent: 0, failed: 0, skipped: 0, reachAdded: 0, reason: 'ad_not_approved' };
  }

  const now = new Date();
  if (camp.endAt && camp.endAt <= now) {
    await db
      .update(promoCampaigns)
      .set({ status: 'completed', updatedAt: now })
      .where(eq(promoCampaigns.id, camp.id));
    await sendPromoNotification({
      telegramUserId: camp.advertiserTelegramId,
      kind: 'completionReports',
      text:
        `🏁 <b>CAMPAIGN COMPLETED</b>\n\n` +
        `• Campaign: <b>#${camp.id} — ${escapeHtml(camp.title)}</b>\n` +
        `• Verified Deliveries: <b>${camp.deliveredCount}</b>\n` +
        `• Failed Deliveries: <b>${camp.failedCount}</b>\n` +
        `• Verified Audience Reach: <b>${camp.verifiedReachTotal.toLocaleString()}</b>`,
    });
    return { ok: true, sent: 0, failed: 0, skipped: 0, reachAdded: 0, reason: 'campaign_expired_completed' };
  }

  const remainingQuota = Math.max(0, camp.maxDeliveries - camp.deliveredCount);
  if (remainingQuota === 0) {
    await db
      .update(promoCampaigns)
      .set({ status: 'completed', updatedAt: now })
      .where(eq(promoCampaigns.id, camp.id));
    return { ok: true, sent: 0, failed: 0, skipped: 0, reachAdded: 0, reason: 'quota_reached' };
  }

  const targets = await resolveAuthorizedTargetsForCampaign(camp);
  if (targets.length === 0) {
    const nextRun = new Date(now.getTime() + Math.max(30, camp.intervalMinutes) * 60_000);
    await db
      .update(promoCampaigns)
      .set({ lastRunAt: now, nextRunAt: nextRun, updatedAt: now })
      .where(eq(promoCampaigns.id, camp.id));
    return { ok: true, sent: 0, failed: 0, skipped: 0, reachAdded: 0, reason: 'no_authorized_targets' };
  }

  const settings = await getAdsGlobalSettings();
  const formattedHtml = formatAdMessageHtml(ad);
  const replyMarkup = buildAdInlineButtons(ad);
  const slotBucket = Math.floor(now.getTime() / (Math.max(30, camp.intervalMinutes) * 60_000));
  const contentHash = crypto
    .createHash('sha256')
    .update(`${camp.id}:${ad.id}:${ad.bodyText}:${ad.mediaFileId || ad.mediaUrl || ''}:${slotBucket}`)
    .digest('hex')
    .slice(0, 32);

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let reachAdded = 0;
  const failureSummaries: string[] = [];

  // Respect Telegram rate limits: cap per-pass deliveries cleanly
  const batchTargets = targets.slice(0, Math.min(remainingQuota, 15));

  for (const target of batchTargets) {
    // Duplicate-message prevention within the same campaign window
    const [dup] = await db
      .select({ id: promoDeliveryLogs.id })
      .from(promoDeliveryLogs)
      .where(
        and(
          eq(promoDeliveryLogs.campaignId, camp.id),
          eq(promoDeliveryLogs.telegramChatId, target.telegramChatId),
          eq(promoDeliveryLogs.contentHash, contentHash),
          eq(promoDeliveryLogs.status, 'sent')
        )
      )
      .limit(1);

    if (dup) {
      skipped++;
      continue;
    }

    // Retry limit check for this destination
    const [failAgg] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(promoDeliveryLogs)
      .where(
        and(
          eq(promoDeliveryLogs.campaignId, camp.id),
          eq(promoDeliveryLogs.telegramChatId, target.telegramChatId),
          eq(promoDeliveryLogs.status, 'failed')
        )
      );
    if ((failAgg?.count ?? 0) >= settings.maxRetriesPerDelivery) {
      skipped++;
      continue;
    }

    let sendRes: { ok: true; messageId: number } | { ok: false; error: string; errorCode?: number };
    const mediaRef = ad.mediaFileId || ad.mediaUrl;
    if ((ad.mediaType === 'photo' || ad.mediaType === 'video') && mediaRef) {
      sendRes = await sendTelegramMediaMessage({
        chatId: target.telegramChatId,
        mediaType: ad.mediaType,
        mediaSource: ad.mediaFileId ? 'file_id' : 'url',
        mediaRef,
        caption: formattedHtml.slice(0, 1020),
        parseMode: 'HTML',
        replyMarkup,
      });
    } else {
      sendRes = await sendTelegramMessage({
        chatId: target.telegramChatId,
        text: formattedHtml,
        parseMode: 'HTML',
        replyMarkup,
      });
    }

    if (sendRes.ok) {
      sent++;
      reachAdded += target.audienceCount;
      await db.insert(promoDeliveryLogs).values({
        campaignId: camp.id,
        adId: ad.id,
        destinationType: target.destinationType,
        telegramChatId: target.telegramChatId,
        destinationTitle: target.title,
        audienceSnapshot: target.audienceCount,
        status: 'sent',
        telegramMessageId: sendRes.messageId,
        contentHash,
        attempt: (failAgg?.count ?? 0) + 1,
        deliveredAt: new Date(),
      });
    } else {
      failed++;
      failureSummaries.push(`${target.title}: ${sendRes.error}`);
      await db.insert(promoDeliveryLogs).values({
        campaignId: camp.id,
        adId: ad.id,
        destinationType: target.destinationType,
        telegramChatId: target.telegramChatId,
        destinationTitle: target.title,
        audienceSnapshot: target.audienceCount,
        status: 'failed',
        errorCode: sendRes.errorCode ?? null,
        errorMessage: sendRes.error.slice(0, 300),
        contentHash,
        attempt: (failAgg?.count ?? 0) + 1,
      });
    }
  }

  const totalDeliveredAfter = camp.deliveredCount + sent;
  const completedNow = totalDeliveredAfter >= camp.maxDeliveries;
  const nextRunAt = completedNow
    ? null
    : new Date(now.getTime() + Math.max(settings.minIntervalMinutes, camp.intervalMinutes) * 60_000);

  await db
    .update(promoCampaigns)
    .set({
      deliveredCount: totalDeliveredAfter,
      failedCount: camp.failedCount + failed,
      skippedCount: camp.skippedCount + skipped,
      verifiedReachTotal: camp.verifiedReachTotal + reachAdded,
      lastRunAt: now,
      nextRunAt,
      status: completedNow ? 'completed' : 'active',
      updatedAt: now,
    })
    .where(eq(promoCampaigns.id, camp.id));

  if (failed > 0) {
    await sendPromoNotification({
      telegramUserId: camp.advertiserTelegramId,
      kind: 'failureAlerts',
      text:
        `⚠️ <b>DELIVERY FAILURE ALERT</b>\n\n` +
        `• Campaign: <b>#${camp.id} — ${escapeHtml(camp.title)}</b>\n` +
        `• Sent: <b>${sent}</b> · Failed: <b>${failed}</b>\n` +
        `• Details:\n${failureSummaries.slice(0, 5).map((s) => `  • ${escapeHtml(s)}`).join('\n')}`,
    });
  }

  if (completedNow) {
    await sendPromoNotification({
      telegramUserId: camp.advertiserTelegramId,
      kind: 'completionReports',
      text:
        `🏁 <b>CAMPAIGN COMPLETED</b>\n\n` +
        `• Campaign: <b>#${camp.id} — ${escapeHtml(camp.title)}</b>\n` +
        `• Total Delivered: <b>${totalDeliveredAfter}</b>\n` +
        `• Verified Reach: <b>${(camp.verifiedReachTotal + reachAdded).toLocaleString()}</b>\n` +
        `• Run <code>/campaignreport ${camp.id}</code> for full stats.`,
    });
  }

  return { ok: true, sent, failed, skipped, reachAdded };
}

export async function runPromoAdsSchedulerTick(): Promise<{ processed: number; sent: number; failed: number }> {
  if (adsTickInFlight) return { processed: 0, sent: 0, failed: 0 };
  adsTickInFlight = true;
  let processed = 0;
  let totalSent = 0;
  let totalFailed = 0;

  try {
    await ensurePromoAdsTables();
    const settings = await getAdsGlobalSettings();
    if (!settings.schedulerEnabled) {
      return { processed: 0, sent: 0, failed: 0 };
    }

    const now = new Date();
    const dueCampaigns = await db
      .select()
      .from(promoCampaigns)
      .where(
        and(
          eq(promoCampaigns.status, 'active'),
          or(lte(promoCampaigns.nextRunAt, now), sql`${promoCampaigns.nextRunAt} IS NULL`)
        )
      )
      .limit(10);

    for (const camp of dueCampaigns) {
      if (camp.startAt && camp.startAt > now) continue;
      const out = await executeCampaignDeliveryPass(camp.id);
      processed++;
      totalSent += out.sent;
      totalFailed += out.failed;
    }

    // Check subscriptions expiring within 48 hours and send reminder once
    const soon = new Date(now.getTime() + 48 * 60 * 60 * 1000);
    const expiringSubs = await db
      .select()
      .from(promoSubscriptions)
      .where(
        and(
          eq(promoSubscriptions.status, 'active'),
          ne(promoSubscriptions.planTier, 'free'),
          lte(promoSubscriptions.expiresAt, soon),
          gte(promoSubscriptions.expiresAt, now),
          sql`${promoSubscriptions.expiryReminderSentAt} IS NULL`
        )
      )
      .limit(20);

    for (const sub of expiringSubs) {
      await sendPromoNotification({
        telegramUserId: sub.telegramUserId,
        kind: 'expiryReminders',
        text:
          `⏳ <b>PROMOTION SUBSCRIPTION EXPIRING SOON</b>\n\n` +
          `• Current Plan: <b>${sub.planTier.toUpperCase()}</b>\n` +
          `• Expires: <code>${sub.expiresAt?.toUTCString() || 'Soon'}</code>\n` +
          `• Renew anytime with <code>/promoplans</code>.`,
      });
      await db
        .update(promoSubscriptions)
        .set({ expiryReminderSentAt: now, updatedAt: now })
        .where(eq(promoSubscriptions.id, sub.id));
    }
  } catch (err) {
    console.warn('[PromoAdsScheduler] Tick warning:', err instanceof Error ? err.message : err);
  } finally {
    adsTickInFlight = false;
  }

  return { processed, sent: totalSent, failed: totalFailed };
}

export function startPromoAdsScheduler(): void {
  if (adsSchedulerTimer) return;
  adsSchedulerTimer = setInterval(() => {
    void runPromoAdsSchedulerTick();
  }, 60_000);
  adsSchedulerTimer.unref();
}

export function stopPromoAdsScheduler(): void {
  if (adsSchedulerTimer) {
    clearInterval(adsSchedulerTimer);
    adsSchedulerTimer = null;
  }
}

// ============================================================
// PROMOTION MESSAGE BUILDER (EXACT REQUESTED VISUAL STYLE)
// ============================================================

export async function buildPromotionCenterMessage(): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
}> {
  await ensurePromoAdsTables();
  const [pkgs, channelStats, deliveryStats, settings] = await Promise.all([
    db
      .select()
      .from(promoPackages)
      .where(eq(promoPackages.isActive, true))
      .orderBy(promoPackages.sortOrder, promoPackages.targetReachMin),
    db
      .select({
        count: sql<number>`count(*)::int`,
        audience: sql<number>`coalesce(sum(${channels.memberCount}), 0)::int`,
      })
      .from(channels)
      .where(and(eq(channels.isActive, true), eq(channels.isAuthorized, true), eq(channels.canPostMessages, true))),
    db
      .select({
        sent: sql<number>`count(*) filter (where ${promoDeliveryLogs.status} = 'sent')::int`,
        reach: sql<number>`coalesce(sum(case when ${promoDeliveryLogs.status} = 'sent' then ${promoDeliveryLogs.audienceSnapshot} else 0 end), 0)::int`,
      })
      .from(promoDeliveryLogs),
    getAdsGlobalSettings(),
  ]);

  const packageLines =
    pkgs.length > 0
      ? pkgs.map((p) => {
          const priceNote = p.priceStars > 0 ? ` — <b>${p.priceStars} ⭐</b>` : '';
          return `➤ ${escapeHtml(p.audienceLabel)}${priceNote}`;
        })
      : [
          '➤ 1K+ Audience',
          '➤ 5K+ Audience',
          '➤ 10K+ Audience',
          '➤ 20K+ Audience',
          '➤ 50K+ Audience',
        ];

  const verifiedChannels = channelStats[0]?.count ?? 0;
  const verifiedAudience = channelStats[0]?.audience ?? 0;
  const verifiedSent = deliveryStats[0]?.sent ?? 0;
  const verifiedReach = deliveryStats[0]?.reach ?? 0;

  const text =
    `📢 <b>TELEGRAM PROMOTION</b>\n\n` +
    `╭━━━━━━━━━━━━━━━━━━╮\n` +
    `✨ <b>ADVERTISEMENT CENTER</b>\n` +
    `╰━━━━━━━━━━━━━━━━━━╯\n\n` +
    `✉️ <b>PROMOTION PACKAGES</b>\n\n` +
    `${packageLines.join('\n')}\n\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `💎 Genuine Campaign Management\n` +
    `📊 Transparent Delivery Reports\n` +
    `🛡️ Admin-Approved Promotions\n` +
    `⚡ Scheduled Campaign Support\n` +
    `━━━━━━━━━━━━━━━━━━\n\n` +
    `📡 <b>Verified Network Stats:</b> ${verifiedChannels} authorized channel(s) · ${verifiedAudience.toLocaleString()} live subscribers\n` +
    `📈 <b>Verified Deliveries:</b> ${verifiedSent.toLocaleString()} post(s) · ${verifiedReach.toLocaleString()} recorded reach\n\n` +
    `💬 Contact ${escapeHtml(settings.adminContact)} for pricing.`;

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: '📦 View Packages', callback_data: 'ads:packages' },
        { text: '💎 Promo Plans', callback_data: 'ads:plans' },
      ],
      [
        { text: '📢 My Ads', callback_data: 'ads:myads:1' },
        { text: '🚀 My Campaigns', callback_data: 'ads:mycampaigns:1' },
      ],
      [
        { text: '🛒 Ad Marketplace', callback_data: 'ads:market:1' },
        { text: '🎨 Ad Studio', callback_data: 'ads:studio' },
      ],
    ],
  };

  return { text, replyMarkup };
}

// ============================================================
// CORE COMMAND HANDLER
// ============================================================

export async function handlePromoCoreCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const { command, rawArgsText, args, message } = params;
  const chatId = message.chat.id;
  const from = message.from;
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const replyTo = isGroup ? message.message_id : undefined;

  if (!from) {
    return { handled: false, failed: false, reason: 'missing_sender', command };
  }

  await ensurePromoAdsTables();
  const userId = String(from.id);
  const username = from.username || null;
  const isAdmin = await isAdsAdminOrOwner(from.id);

  const sendHtml = async (
    text: string,
    replyMarkup?: { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> }
  ) => {
    const res = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyTo,
      parseMode: 'HTML',
      text,
      replyMarkup,
    });
    return {
      handled: true,
      failed: !res.ok,
      reason: `ads_${command}`,
      command,
      replyMessageId: res.ok ? res.messageId : undefined,
    };
  };

  // ==========================================================
  // SECTION 1: PROMOTION PACKAGES & CAMPAIGNS
  // ==========================================================

  if (command === 'promotion') {
    const hub = await buildPromotionCenterMessage();
    return sendHtml(hub.text, hub.replyMarkup);
  }

  if (command === 'packages') {
    const pkgs = await db
      .select()
      .from(promoPackages)
      .where(eq(promoPackages.isActive, true))
      .orderBy(promoPackages.sortOrder, promoPackages.targetReachMin);

    if (pkgs.length === 0) {
      return sendHtml('📦 <b>Promotion Packages</b>\nNo active packages configured yet. Contact an admin.');
    }

    const lines = [
      '📦 <b>TELEGRAM PROMOTION PACKAGES</b>',
      '<i>Genuine scheduled placements across authorized channels. No fake members or guaranteed growth promises.</i>',
      '',
    ];
    for (const p of pkgs) {
      const priceText = p.priceStars > 0 ? `${p.priceStars} ⭐` : escapeHtml(p.priceLabel);
      lines.push(
        `➤ <b>${escapeHtml(p.name)}</b> (<code>${escapeHtml(p.slug)}</code>)\n` +
          `   • Target Audience: <b>${escapeHtml(p.audienceLabel)}</b>\n` +
          `   • Price: <b>${priceText}</b> · Duration: <b>${p.durationDays}d</b> · Up to <b>${p.maxPosts}</b> scheduled posts\n` +
          `   • ${escapeHtml(p.description)}`
      );
    }
    lines.push(
      '',
      '🚀 <b>Launch a Campaign:</b>',
      '1. Create your ad: <code>/createad Title | Your ad text | https://yoursite.com | https://t.me/yourchannel</code>',
      '2. Submit campaign: <code>/promote 1k | &lt;ad_id&gt; | [interval_min] | [timezone]</code>'
    );
    return sendHtml(lines.join('\n'), {
      inline_keyboard: [[{ text: '💎 View Promo Subscriptions', callback_data: 'ads:plans' }]],
    });
  }

  if (command === 'promotionhelp') {
    return sendHtml(
      `📢 <b>TELEGRAM ADS &amp; PROMOTION GUIDE</b>\n\n` +
        `<b>1. Packages &amp; Campaigns</b>\n` +
        `• <code>/promotion</code> — Advertisement Center\n` +
        `• <code>/packages</code> — View audience packages\n` +
        `• <code>/promote &lt;pkg&gt; | &lt;ad_id&gt; | [interval_min] | [tz]</code> — Create campaign\n` +
        `• <code>/mycampaigns</code> · <code>/campaigninfo &lt;id&gt;</code> · <code>/promotionhistory</code>\n\n` +
        `<b>2. Advertisement Management</b>\n` +
        `• <code>/createad Title | Text | [Website] | [TelegramLink] | [Category]</code> (reply to a photo/video for media ads)\n` +
        `• <code>/myads</code> · <code>/editad</code> · <code>/deletead</code> · <code>/pausead</code> · <code>/resumead</code>\n` +
        `• <code>/adstats &lt;id&gt;</code> · <code>/adpreview &lt;id&gt;</code>\n\n` +
        `<b>3. Marketplace, Channels &amp; Bookings</b>\n` +
        `• <code>/admarket</code> · <code>/browseads</code> · <code>/postad</code> · <code>/buyad</code> · <code>/sellad</code>\n` +
        `• <code>/channels</code> · <code>/addchannel</code> · <code>/channelverify</code> · <code>/bookpromo</code> · <code>/mybookings</code>\n\n` +
        `<b>4. Studio, Tracking, Business &amp; AI</b>\n` +
        `• <code>/adstudio</code> · <code>/adtemplates</code> · <code>/adbranding</code> · <code>/adimage &lt;ad_id&gt;</code>\n` +
        `• <code>/trackcampaign &lt;id&gt;</code> · <code>/campaignreport &lt;id&gt;</code> · <code>/clickstats &lt;id&gt;</code>\n` +
        `• <code>/business</code> · <code>/adassistant</code> · <code>/suggestad</code> · <code>/rewritead</code> · <code>/campaignideas</code>\n` +
        `• <code>/adpolicy</code> · <code>/reportad</code> · <code>/appealad</code> · <code>/adnotifications</code>`
    );
  }

  if (command === 'promote') {
    const blockCheck = await isAdvertiserBlocked(userId);
    if (blockCheck.blocked) {
      return sendHtml(
        `⛔ <b>Advertiser Account Restricted</b>\nReason: ${escapeHtml(blockCheck.reason || 'Policy violation')}\nUse <code>/appealad</code> to submit an appeal.`
      );
    }

    if (!rawArgsText.trim()) {
      const hub = await buildPromotionCenterMessage();
      return sendHtml(
        `${hub.text}\n\n<b>Start a Campaign:</b>\n<code>/promote &lt;package_slug&gt; | &lt;ad_id&gt; | [interval_minutes] | [timezone]</code>\nExample: <code>/promote 5k | 1 | 180 | Asia/Kolkata</code>`,
        hub.replyMarkup
      );
    }

    const parts = rawArgsText.split('|').map((s) => s.trim()).filter(Boolean);
    const pkgSlug = (parts[0] || args[0] || '').toLowerCase();
    const adIdNum = Number(parts[1] || args[1]);
    let targetDestinationType: 'channels' | 'groups' | 'both' | 'selected' = 'channels';
    let targetChatIds: string[] = [];
    let requestedInterval = 360;
    let requestedTz = (await getAdsGlobalSettings()).defaultTimezone;

    const thirdLower = (parts[2] || '').toLowerCase();
    if (thirdLower === 'selected' || thirdLower === 'channels' || thirdLower === 'groups' || thirdLower === 'both') {
      targetDestinationType = thirdLower;
      if (thirdLower === 'selected') {
        targetChatIds = (parts[3] || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        requestedInterval = parts[4] ? Number(parts[4]) : 360;
        if (parts[5]) requestedTz = parts[5];
      } else {
        requestedInterval = parts[3] ? Number(parts[3]) : 360;
        if (parts[4]) requestedTz = parts[4];
      }
    } else {
      requestedInterval = parts[2] ? Number(parts[2]) : 360;
      if (parts[3]) requestedTz = parts[3];
    }

    if (!pkgSlug || !Number.isInteger(adIdNum) || adIdNum <= 0) {
      return sendHtml(
        `⚠️ <b>Usage:</b> <code>/promote &lt;package_slug&gt; | &lt;ad_id&gt; | [interval_min] | [timezone]</code>\n` +
          `Example: <code>/promote 1k | 1 | 180 | UTC</code>\n` +
          `Run <code>/packages</code> to see package slugs and <code>/myads</code> to find your Ad ID.`
      );
    }

    const [pkg] = await db
      .select()
      .from(promoPackages)
      .where(and(eq(promoPackages.slug, pkgSlug), eq(promoPackages.isActive, true)))
      .limit(1);
    if (!pkg) {
      return sendHtml(`❌ Promotion package <code>${escapeHtml(pkgSlug)}</code> not found. Run <code>/packages</code>.`);
    }

    const [ad] = await db
      .select()
      .from(promoAdvertisements)
      .where(eq(promoAdvertisements.id, adIdNum))
      .limit(1);
    if (!ad || (!isAdmin && ad.advertiserTelegramId !== userId)) {
      return sendHtml(`❌ Advertisement <code>#${adIdNum}</code> not found or you do not own it.`);
    }
    if (ad.status === 'rejected' || ad.status === 'archived') {
      return sendHtml(`⛔ Ad <code>#${ad.id}</code> has status <b>${escapeHtml(ad.status)}</b>. Edit or create a compliant ad first.`);
    }

    // Duplicate campaign prevention (same user + ad + package within 1 hour) checked before quota
    const hourBucket = Math.floor(Date.now() / (60 * 60 * 1000));
    const dedupeKey = `camp_${userId}_${ad.id}_${pkg.id}_${hourBucket}`;
    const [existingDup] = await db
      .select()
      .from(promoCampaigns)
      .where(eq(promoCampaigns.dedupeKey, dedupeKey))
      .limit(1);
    if (existingDup) {
      return sendHtml(
        `ℹ️ <b>Duplicate Campaign Prevented</b>\nCampaign <code>#${existingDup.id}</code> for Ad <code>#${ad.id}</code> and package <b>${escapeHtml(pkg.name)}</b> already exists (Status: <b>${escapeHtml(existingDup.status)}</b>).`
      );
    }

    // Check subscription active campaign quota
    const sub = await getEffectivePromoSubscription(userId);
    const [activeCountRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(promoCampaigns)
      .where(
        and(
          eq(promoCampaigns.advertiserTelegramId, userId),
          inArray(promoCampaigns.status, ['active', 'pending_approval'])
        )
      );
    if (!isAdmin && (activeCountRow?.count ?? 0) >= sub.maxActiveCampaigns) {
      return sendHtml(
        `⚠️ <b>Campaign Limit Reached</b>\n` +
          `Your <b>${sub.planTier.toUpperCase()}</b> plan allows up to <b>${sub.maxActiveCampaigns}</b> active/pending campaign(s).\n` +
          `Upgrade with <code>/promoplans</code> or pause/complete an existing campaign.`
      );
    }

    const settings = await getAdsGlobalSettings();
    const safeInterval = Number.isFinite(requestedInterval)
      ? Math.max(settings.minIntervalMinutes, Math.min(10080, Math.round(requestedInterval)))
      : 360;
    const safeTz = isValidTimezone(requestedTz) ? requestedTz : settings.defaultTimezone;

    const now = new Date();
    const endAt = new Date(now.getTime() + pkg.durationDays * 24 * 60 * 60 * 1000);
    const paymentStatus = pkg.priceStars > 0 ? 'unpaid' : 'free_plan';
    const initialStatus = isAdmin && ad.status === 'approved' && paymentStatus === 'free_plan'
      ? 'active'
      : 'pending_approval';

    const [created] = await db
      .insert(promoCampaigns)
      .values({
        adId: ad.id,
        packageId: pkg.id,
        advertiserTelegramId: userId,
        title: `${pkg.name} — ${ad.title}`.slice(0, 120),
        status: initialStatus,
        targetDestinationType,
        targetChatIds,
        intervalMinutes: safeInterval,
        timezone: safeTz,
        startAt: now,
        endAt,
        nextRunAt: initialStatus === 'active' ? now : null,
        maxDeliveries: pkg.maxPosts,
        paymentStatus,
        approvedBy: initialStatus === 'active' ? userId : null,
        approvedAt: initialStatus === 'active' ? now : null,
        dedupeKey,
      })
      .returning();

    const buttons: Array<Array<{ text: string; callback_data: string }>> = [];
    if (pkg.priceStars > 0) {
      buttons.push([{ text: `⭐ Pay ${pkg.priceStars} Stars`, callback_data: `ads:paycamp:${created.id}` }]);
    }
    buttons.push([{ text: '📊 Campaign Info', callback_data: `ads:campinfo:${created.id}` }]);

    return sendHtml(
      `🚀 <b>PROMOTION CAMPAIGN CREATED (#${created.id})</b>\n\n` +
        `• Package: <b>${escapeHtml(pkg.name)}</b>\n` +
        `• Ad: <b>#${ad.id} — ${escapeHtml(ad.title)}</b>\n` +
        `• Schedule: Every <b>${safeInterval} min</b> (${escapeHtml(safeTz)})\n` +
        `• Duration: <b>${pkg.durationDays} days</b> (Max <b>${pkg.maxPosts}</b> authorized posts)\n` +
        `• Payment Status: <b>${escapeHtml(paymentStatus)}</b>${pkg.priceStars > 0 ? ` (${pkg.priceStars} ⭐)` : ''}\n` +
        `• Review Status: <b>${escapeHtml(created.status)}</b>\n\n` +
        `🛡️ <i>Campaigns only deliver to authorized, opted-in channels after admin approval.</i>`,
      { inline_keyboard: buttons }
    );
  }

  if (command === 'mycampaigns') {
    const page = Math.max(1, Number(args[0]) || 1);
    const pageSize = 8;
    const rows = await db
      .select()
      .from(promoCampaigns)
      .where(eq(promoCampaigns.advertiserTelegramId, userId))
      .orderBy(desc(promoCampaigns.createdAt))
      .limit(pageSize + 1)
      .offset((page - 1) * pageSize);

    const hasNext = rows.length > pageSize;
    const slice = rows.slice(0, pageSize);

    if (slice.length === 0) {
      return sendHtml(
        `🚀 <b>MY CAMPAIGNS</b>\n\nYou have not created any promotion campaigns yet.\nStart with <code>/createad</code> and <code>/promote</code>.`
      );
    }

    const lines = [`🚀 <b>MY CAMPAIGNS (Page ${page})</b>`, ''];
    for (const c of slice) {
      lines.push(
        `• <b>#${c.id} — ${escapeHtml(c.title)}</b>\n` +
          `  Status: <b>${escapeHtml(c.status)}</b> · Pay: <b>${escapeHtml(c.paymentStatus)}</b>\n` +
          `  Sent: <b>${c.deliveredCount}/${c.maxDeliveries}</b> · Failed: <b>${c.failedCount}</b> · Reach: <b>${c.verifiedReachTotal.toLocaleString()}</b>`
      );
    }
    lines.push('', 'Run <code>/campaigninfo &lt;id&gt;</code> for full details.');

    const nav: Array<{ text: string; callback_data: string }> = [];
    if (page > 1) nav.push({ text: '⬅️ Prev', callback_data: `ads:mycampaigns:${page - 1}` });
    if (hasNext) nav.push({ text: 'Next ➡️', callback_data: `ads:mycampaigns:${page + 1}` });
    return sendHtml(lines.join('\n'), nav.length ? { inline_keyboard: [nav] } : undefined);
  }

  if (command === 'campaigninfo') {
    const id = Number(args[0]);
    if (!Number.isInteger(id) || id <= 0) {
      return sendHtml('⚠️ Usage: <code>/campaigninfo &lt;campaign_id&gt;</code>');
    }
    const [c] = await db.select().from(promoCampaigns).where(eq(promoCampaigns.id, id)).limit(1);
    if (!c || (!isAdmin && c.advertiserTelegramId !== userId)) {
      return sendHtml(`❌ Campaign <code>#${id}</code> not found.`);
    }
    const [ad] = await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, c.adId)).limit(1);

    return sendHtml(
      `📊 <b>CAMPAIGN DETAILS — #${c.id}</b>\n\n` +
        `• Title: <b>${escapeHtml(c.title)}</b>\n` +
        `• Linked Ad: <b>#${c.adId}</b> (${ad ? escapeHtml(ad.title) : 'Removed'})\n` +
        `• Status: <b>${escapeHtml(c.status)}</b>\n` +
        `• Payment: <b>${escapeHtml(c.paymentStatus)}</b>${c.starsPaid > 0 ? ` (${c.starsPaid} ⭐ confirmed)` : ''}\n` +
        `• Schedule: Every <b>${c.intervalMinutes} min</b> (${escapeHtml(c.timezone)})\n` +
        `• Start: <code>${c.startAt ? c.startAt.toISOString().slice(0, 16) + ' UTC' : 'Pending'}</code>\n` +
        `• End: <code>${c.endAt ? c.endAt.toISOString().slice(0, 16) + ' UTC' : 'Not set'}</code>\n` +
        `• Next Scheduled Run: <code>${c.nextRunAt ? c.nextRunAt.toISOString().slice(0, 16) + ' UTC' : 'None'}</code>\n\n` +
        `<b>Verified Delivery Report:</b>\n` +
        `• Delivered: <b>${c.deliveredCount}/${c.maxDeliveries}</b>\n` +
        `• Failed: <b>${c.failedCount}</b> · Skipped: <b>${c.skippedCount}</b>\n` +
        `• Verified Reach: <b>${c.verifiedReachTotal.toLocaleString()}</b>\n` +
        `• Measured Clicks: <b>${ad?.clickCount ?? c.clickCount}</b> · Conversions: <b>${ad?.conversionCount ?? c.conversionCount}</b>` +
        (c.rejectionReason ? `\n\n⛔ Rejection Reason: ${escapeHtml(c.rejectionReason)}` : ''),
      {
        inline_keyboard: [
          [
            { text: '📈 Full Report', callback_data: `ads:report:${c.id}` },
            c.status === 'active'
              ? { text: '⏸️ Pause', callback_data: `ads:pausecamp:${c.id}` }
              : { text: '▶️ Resume', callback_data: `ads:resumecamp:${c.id}` },
          ],
        ],
      }
    );
  }

  if (command === 'promotionhistory') {
    const rows = await db
      .select()
      .from(promoCampaigns)
      .where(
        and(
          eq(promoCampaigns.advertiserTelegramId, userId),
          inArray(promoCampaigns.status, ['completed', 'rejected', 'cancelled'])
        )
      )
      .orderBy(desc(promoCampaigns.updatedAt))
      .limit(15);

    if (rows.length === 0) {
      return sendHtml('📜 <b>PROMOTION HISTORY</b>\n\nNo completed or archived campaigns yet.');
    }

    const lines = ['📜 <b>PROMOTION HISTORY</b>', ''];
    for (const c of rows) {
      lines.push(
        `• <b>#${c.id} — ${escapeHtml(c.title)}</b> [${escapeHtml(c.status)}]\n` +
          `  Delivered: <b>${c.deliveredCount}</b> · Failed: <b>${c.failedCount}</b> · Reach: <b>${c.verifiedReachTotal.toLocaleString()}</b> · Paid: <b>${c.starsPaid} ⭐</b>`
      );
    }
    return sendHtml(lines.join('\n'));
  }

  // ==========================================================
  // SECTION 2: ADVERTISEMENT MANAGEMENT
  // ==========================================================

  if (command === 'ads') {
    const [adCounts] = await db
      .select({
        total: sql<number>`count(*)::int`,
        approved: sql<number>`count(*) filter (where ${promoAdvertisements.status} = 'approved')::int`,
        pending: sql<number>`count(*) filter (where ${promoAdvertisements.status} = 'pending_review')::int`,
        clicks: sql<number>`coalesce(sum(${promoAdvertisements.clickCount}), 0)::int`,
      })
      .from(promoAdvertisements)
      .where(eq(promoAdvertisements.advertiserTelegramId, userId));

    const sub = await getEffectivePromoSubscription(userId);
    return sendHtml(
      `📢 <b>ADVERTISEMENT MANAGER</b>\n\n` +
        `• Your Plan: <b>${sub.planTier.toUpperCase()}</b> (${sub.maxActiveCampaigns} active campaigns)\n` +
        `• Your Ads: <b>${adCounts?.total ?? 0}</b> total · <b>${adCounts?.approved ?? 0}</b> approved · <b>${adCounts?.pending ?? 0}</b> pending review\n` +
        `• Total Measured Clicks: <b>${(adCounts?.clicks ?? 0).toLocaleString()}</b>\n\n` +
        `<b>Quick Commands:</b>\n` +
        `• <code>/createad Title | Message | [Website] | [TelegramLink] | [Category]</code>\n` +
        `• <code>/myads</code> · <code>/editad</code> · <code>/deletead</code> · <code>/pausead</code> · <code>/resumead</code>\n` +
        `• <code>/adstats &lt;id&gt;</code> · <code>/adpreview &lt;id&gt;</code>`,
      {
        inline_keyboard: [
          [
            { text: '📋 My Ads', callback_data: 'ads:myads:1' },
            { text: '🚀 My Campaigns', callback_data: 'ads:mycampaigns:1' },
          ],
          [
            { text: '📦 Packages', callback_data: 'ads:packages' },
            { text: '🎨 Ad Studio', callback_data: 'ads:studio' },
          ],
        ],
      }
    );
  }

  if (command === 'createad') {
    const blockCheck = await isAdvertiserBlocked(userId);
    if (blockCheck.blocked) {
      return sendHtml(
        `⛔ <b>Advertiser Account Restricted</b>\nReason: ${escapeHtml(blockCheck.reason || 'Policy violation')}`
      );
    }

    const parts = rawArgsText.split('|').map((s) => s.trim());
    const title = parts[0] || '';
    const bodyText = parts[1] || '';
    if (!title || !bodyText) {
      return sendHtml(
        `📢 <b>CREATE ADVERTISEMENT</b>\n\n` +
          `<b>Usage:</b>\n<code>/createad Title | Ad copy text | [https://website.com] | [https://t.me/channel] | [Category]</code>\n\n` +
          `<b>Media Support:</b>\n` +
          `• Reply to a <b>Photo</b> or <b>Video</b> message with <code>/createad ...</code> to attach media automatically.\n` +
          `• Or append an HTTPS media URL in the optional 6th field: <code>| https://.../banner.jpg</code>`
      );
    }

    const websiteUrl = sanitizeHttpsUrl(parts[2]);
    const telegramLink = sanitizeHttpsUrl(parts[3]);
    const category = (parts[4] || 'General').slice(0, 40);
    const optionalMediaUrl = sanitizeHttpsUrl(parts[5]);

    let mediaType: 'text' | 'photo' | 'video' = 'text';
    let mediaFileId: string | null = null;
    let mediaUrl: string | null = null;

    const replyMsg = message.reply_to_message as
      | (typeof message.reply_to_message & {
          photo?: Array<{ file_id: string }>;
          video?: { file_id: string };
        })
      | undefined;

    if (replyMsg?.photo && replyMsg.photo.length > 0) {
      mediaType = 'photo';
      mediaFileId = replyMsg.photo[replyMsg.photo.length - 1].file_id;
    } else if (replyMsg?.video?.file_id) {
      mediaType = 'video';
      mediaFileId = replyMsg.video.file_id;
    } else if (optionalMediaUrl) {
      mediaUrl = optionalMediaUrl;
      mediaType = /\.(mp4|mov|webm)(\?|$)/i.test(optionalMediaUrl) ? 'video' : 'photo';
    }

    // Automated Ad Safety & Policy Check
    const safety = screenAdContent(title, bodyText, [websiteUrl, telegramLink]);
    const settings = await getAdsGlobalSettings();
    const initialStatus = safety.autoBlock && settings.strictSafetyModeration ? 'rejected' : 'pending_review';
    const trackingCode = `ad_${crypto.randomBytes(6).toString('hex')}`;

    const [created] = await db
      .insert(promoAdvertisements)
      .values({
        advertiserTelegramId: userId,
        advertiserUsername: username,
        title: title.slice(0, 120),
        mediaType,
        bodyText: bodyText.slice(0, 2000),
        mediaFileId,
        mediaUrl,
        websiteUrl,
        telegramLink,
        category,
        status: initialStatus,
        safetyScore: safety.score,
        safetyFlags: safety.flags,
        rejectionReason:
          initialStatus === 'rejected'
            ? `Automated safety review flagged: ${safety.flags.join(', ')}`
            : null,
        trackingCode,
      })
      .returning();

    if (initialStatus === 'rejected') {
      return sendHtml(
        `🛡️ <b>AD FLAGGED BY SAFETY POLICY (#${created.id})</b>\n\n` +
          `Your advertisement was automatically rejected due to prohibited or misleading claims:\n` +
          `• Flags: <code>${escapeHtml(safety.flags.join(', '))}</code>\n` +
          `• Safety Score: <b>${safety.score}/100</b>\n\n` +
          `Review <code>/adpolicy</code>, edit your ad with <code>/editad ${created.id} | ...</code>, or submit <code>/appealad ${created.id} | reason</code>.`
      );
    }

    return sendHtml(
      `✅ <b>ADVERTISEMENT SUBMITTED FOR REVIEW (#${created.id})</b>\n\n` +
        `• Title: <b>${escapeHtml(created.title)}</b>\n` +
        `• Media Type: <b>${escapeHtml(created.mediaType.toUpperCase())}</b>\n` +
        `• Category: <b>${escapeHtml(created.category)}</b>\n` +
        `• Tracking Code: <code>${escapeHtml(created.trackingCode)}</code>\n` +
        `• Safety Score: <b>${created.safetyScore}/100</b>\n` +
        `• Status: <b>Pending Admin Approval</b>\n\n` +
        `Preview with <code>/adpreview ${created.id}</code> or book a package with <code>/promote 1k | ${created.id}</code>.`,
      {
        inline_keyboard: [
          [
            { text: '👁️ Preview Ad', callback_data: `ads:preview:${created.id}` },
            { text: '📊 Ad Stats', callback_data: `ads:adstats:${created.id}` },
          ],
        ],
      }
    );
  }

  if (command === 'editad') {
    const parts = rawArgsText.split('|').map((s) => s.trim());
    const adId = Number(parts[0]);
    if (!Number.isInteger(adId) || adId <= 0 || parts.length < 3) {
      return sendHtml(
        `⚠️ <b>Usage:</b>\n` +
          `• <code>/editad &lt;ad_id&gt; | title | New Title</code>\n` +
          `• <code>/editad &lt;ad_id&gt; | text | New ad body text</code>\n` +
          `• <code>/editad &lt;ad_id&gt; | website | https://example.com</code>\n` +
          `• <code>/editad &lt;ad_id&gt; | telegram | https://t.me/channel</code>\n` +
          `• <code>/editad &lt;ad_id&gt; | template | luxury|kawaii|business|standard</code>\n` +
          `• <code>/editad &lt;ad_id&gt; | category | Crypto|Education|Tech</code>`
      );
    }

    const [ad] = await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, adId)).limit(1);
    if (!ad || (!isAdmin && ad.advertiserTelegramId !== userId)) {
      return sendHtml(`❌ Advertisement <code>#${adId}</code> not found or access denied.`);
    }

    const field = parts[1].toLowerCase();
    const value = parts.slice(2).join(' | ').trim();
    const patch: Partial<typeof promoAdvertisements.$inferInsert> = { updatedAt: new Date() };

    if (field === 'title') patch.title = value.slice(0, 120);
    else if (field === 'text' || field === 'body' || field === 'caption') patch.bodyText = value.slice(0, 2000);
    else if (field === 'website' || field === 'url') {
      const clean = sanitizeHttpsUrl(value);
      if (!clean) return sendHtml('❌ Invalid website URL. Must be a public https:// URL.');
      patch.websiteUrl = clean;
    } else if (field === 'telegram' || field === 'link') {
      const clean = sanitizeHttpsUrl(value);
      if (!clean) return sendHtml('❌ Invalid Telegram link. Use @username or https://t.me/...');
      patch.telegramLink = clean;
    } else if (field === 'template' || field === 'style') {
      if (!['standard', 'luxury', 'kawaii', 'business'].includes(value.toLowerCase())) {
        return sendHtml('❌ Template must be one of: <code>standard</code>, <code>luxury</code>, <code>kawaii</code>, <code>business</code>.');
      }
      patch.templateStyle = value.toLowerCase();
    } else if (field === 'category') {
      patch.category = value.slice(0, 40);
    } else if (field === 'watermark') {
      patch.watermarkText = value.slice(0, 60);
    } else {
      return sendHtml('❌ Unknown field. Supported: <code>title</code>, <code>text</code>, <code>website</code>, <code>telegram</code>, <code>template</code>, <code>category</code>, <code>watermark</code>.');
    }

    const nextTitle = patch.title ?? ad.title;
    const nextBody = patch.bodyText ?? ad.bodyText;
    const safety = screenAdContent(nextTitle, nextBody, [patch.websiteUrl ?? ad.websiteUrl, patch.telegramLink ?? ad.telegramLink]);
    patch.safetyScore = safety.score;
    patch.safetyFlags = safety.flags;

    if (field === 'title' || field === 'text' || field === 'body' || field === 'caption' || field === 'website' || field === 'telegram') {
      patch.status = safety.autoBlock ? 'rejected' : isAdmin ? ad.status : 'pending_review';
    }

    const [updated] = await db
      .update(promoAdvertisements)
      .set(patch)
      .where(eq(promoAdvertisements.id, ad.id))
      .returning();

    return sendHtml(
      `✅ <b>ADVERTISEMENT UPDATED (#${updated.id})</b>\n\n` +
        `• Updated Field: <b>${escapeHtml(field)}</b>\n` +
        `• Status: <b>${escapeHtml(updated.status)}</b>\n` +
        `• Safety Score: <b>${updated.safetyScore}/100</b>\n` +
        `Preview changes with <code>/adpreview ${updated.id}</code>.`
    );
  }

  if (command === 'deletead') {
    const adId = Number(args[0]);
    if (!Number.isInteger(adId) || adId <= 0) {
      return sendHtml('⚠️ Usage: <code>/deletead &lt;ad_id&gt;</code>');
    }
    const [ad] = await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, adId)).limit(1);
    if (!ad || (!isAdmin && ad.advertiserTelegramId !== userId)) {
      return sendHtml(`❌ Advertisement <code>#${adId}</code> not found or access denied.`);
    }

    await db
      .update(promoCampaigns)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(and(eq(promoCampaigns.adId, ad.id), inArray(promoCampaigns.status, ['active', 'paused', 'pending_approval'])));

    await db
      .update(promoAdvertisements)
      .set({ status: 'archived', updatedAt: new Date() })
      .where(eq(promoAdvertisements.id, ad.id));

    return sendHtml(`🗑️ Advertisement <code>#${ad.id}</code> (<b>${escapeHtml(ad.title)}</b>) has been deleted and any linked active campaigns stopped.`);
  }

  if (command === 'pausead' || command === 'resumead') {
    const adId = Number(args[0]);
    if (!Number.isInteger(adId) || adId <= 0) {
      return sendHtml(`⚠️ Usage: <code>/${command} &lt;ad_id&gt;</code>`);
    }
    const [ad] = await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, adId)).limit(1);
    if (!ad || (!isAdmin && ad.advertiserTelegramId !== userId)) {
      return sendHtml(`❌ Advertisement <code>#${adId}</code> not found or access denied.`);
    }

    const now = new Date();
    if (command === 'pausead') {
      await db
        .update(promoAdvertisements)
        .set({ status: 'paused', updatedAt: now })
        .where(eq(promoAdvertisements.id, ad.id));
      await db
        .update(promoCampaigns)
        .set({ status: 'paused', updatedAt: now })
        .where(and(eq(promoCampaigns.adId, ad.id), eq(promoCampaigns.status, 'active')));
      return sendHtml(`⏸️ Advertisement <code>#${ad.id}</code> and its active campaigns have been paused.`);
    } else {
      if (ad.status !== 'paused') {
        return sendHtml(`ℹ️ Ad <code>#${ad.id}</code> has status <b>${escapeHtml(ad.status)}</b>. Only paused ads can be resumed.`);
      }
      if (!ad.reviewedBy && !isAdmin) {
        return sendHtml(`⛔ Ad <code>#${ad.id}</code> requires admin approval before resuming.`);
      }
      await db
        .update(promoAdvertisements)
        .set({ status: 'approved', updatedAt: now })
        .where(eq(promoAdvertisements.id, ad.id));
      await db
        .update(promoCampaigns)
        .set({ status: 'active', nextRunAt: now, updatedAt: now })
        .where(and(eq(promoCampaigns.adId, ad.id), eq(promoCampaigns.status, 'paused')));
      return sendHtml(`▶️ Advertisement <code>#${ad.id}</code> and its paused campaigns have been resumed.`);
    }
  }

  if (command === 'myads') {
    const page = Math.max(1, Number(args[0]) || 1);
    const pageSize = 8;
    const rows = await db
      .select()
      .from(promoAdvertisements)
      .where(and(eq(promoAdvertisements.advertiserTelegramId, userId), ne(promoAdvertisements.status, 'archived')))
      .orderBy(desc(promoAdvertisements.createdAt))
      .limit(pageSize + 1)
      .offset((page - 1) * pageSize);

    const hasNext = rows.length > pageSize;
    const slice = rows.slice(0, pageSize);

    if (slice.length === 0) {
      return sendHtml('📢 <b>MY ADVERTISEMENTS</b>\n\nNo advertisements yet. Create one with <code>/createad Title | Body</code>.');
    }

    const lines = [`📢 <b>MY ADVERTISEMENTS (Page ${page})</b>`, ''];
    for (const a of slice) {
      lines.push(
        `• <b>#${a.id} — ${escapeHtml(a.title)}</b> [${escapeHtml(a.mediaType.toUpperCase())}]\n` +
          `  Status: <b>${escapeHtml(a.status)}</b> · Template: <b>${escapeHtml(a.templateStyle)}</b> · Clicks: <b>${a.clickCount}</b>`
      );
    }
    lines.push('', 'Use <code>/adpreview &lt;id&gt;</code> or <code>/adstats &lt;id&gt;</code>.');
    const nav: Array<{ text: string; callback_data: string }> = [];
    if (page > 1) nav.push({ text: '⬅️ Prev', callback_data: `ads:myads:${page - 1}` });
    if (hasNext) nav.push({ text: 'Next ➡️', callback_data: `ads:myads:${page + 1}` });
    return sendHtml(lines.join('\n'), nav.length ? { inline_keyboard: [nav] } : undefined);
  }

  if (command === 'adstats') {
    const adId = Number(args[0]);
    if (!Number.isInteger(adId) || adId <= 0) {
      return sendHtml('⚠️ Usage: <code>/adstats &lt;ad_id&gt;</code>');
    }
    const [ad] = await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, adId)).limit(1);
    if (!ad || (!isAdmin && ad.advertiserTelegramId !== userId)) {
      return sendHtml(`❌ Advertisement <code>#${adId}</code> not found.`);
    }
    const [delAgg] = await db
      .select({
        sent: sql<number>`count(*) filter (where ${promoDeliveryLogs.status} = 'sent')::int`,
        failed: sql<number>`count(*) filter (where ${promoDeliveryLogs.status} = 'failed')::int`,
        reach: sql<number>`coalesce(sum(case when ${promoDeliveryLogs.status} = 'sent' then ${promoDeliveryLogs.audienceSnapshot} else 0 end), 0)::int`,
      })
      .from(promoDeliveryLogs)
      .where(eq(promoDeliveryLogs.adId, ad.id));

    return sendHtml(
      `📊 <b>ADVERTISEMENT STATISTICS — #${ad.id}</b>\n\n` +
        `• Title: <b>${escapeHtml(ad.title)}</b>\n` +
        `• Status: <b>${escapeHtml(ad.status)}</b> · Safety: <b>${ad.safetyScore}/100</b>\n` +
        `• Media: <b>${escapeHtml(ad.mediaType.toUpperCase())}</b> · Template: <b>${escapeHtml(ad.templateStyle)}</b>\n` +
        `• Tracking Code: <code>${escapeHtml(ad.trackingCode)}</code>\n\n` +
        `<b>Verified Metrics (Real Data Only):</b>\n` +
        `• Messages Delivered: <b>${delAgg?.sent ?? 0}</b>\n` +
        `• Failed Deliveries: <b>${delAgg?.failed ?? 0}</b>\n` +
        `• Verified Audience Reach: <b>${(delAgg?.reach ?? 0).toLocaleString()}</b>\n` +
        `• Measured Link Clicks: <b>${ad.clickCount}</b>\n` +
        `• Verified Conversions: <b>${ad.conversionCount}</b>`
    );
  }

  if (command === 'adpreview') {
    const adId = Number(args[0]);
    if (!Number.isInteger(adId) || adId <= 0) {
      return sendHtml('⚠️ Usage: <code>/adpreview &lt;ad_id&gt;</code>');
    }
    const [ad] = await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, adId)).limit(1);
    if (!ad || (!isAdmin && ad.advertiserTelegramId !== userId)) {
      return sendHtml(`❌ Advertisement <code>#${adId}</code> not found.`);
    }

    const formatted = `👁️ <b>AD PREVIEW (#${ad.id} · ${escapeHtml(ad.templateStyle.toUpperCase())})</b>\n\n${formatAdMessageHtml(ad)}`;
    const replyMarkup = buildAdInlineButtons(ad);
    const mediaRef = ad.mediaFileId || ad.mediaUrl;
    if ((ad.mediaType === 'photo' || ad.mediaType === 'video') && mediaRef) {
      const res = await sendTelegramMediaMessage({
        chatId,
        mediaType: ad.mediaType,
        mediaSource: ad.mediaFileId ? 'file_id' : 'url',
        mediaRef,
        caption: formatted.slice(0, 1020),
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        replyMarkup,
      });
      if (res.ok) {
        return { handled: true, failed: false, reason: 'ads_adpreview_media', command, replyMessageId: res.messageId };
      }
    }
    return sendHtml(formatted, replyMarkup);
  }

  // ==========================================================
  // SECTION 4: PROMOTION SUBSCRIPTION PLANS & NOTIFICATIONS
  // ==========================================================

  if (command === 'promoplans' || command === 'adplans') {
    const [pricing, sub] = await Promise.all([
      getPromoPricingSummary(),
      getEffectivePromoSubscription(userId),
    ]);
    const buttons: Array<Array<{ text: string; callback_data: string }>> = [];
    if (pricing.monthlyStars > 0) {
      buttons.push([{ text: `⭐ Subscribe Monthly (${pricing.monthlyStars} Stars)`, callback_data: 'ads:sub:monthly' }]);
    }
    if (pricing.yearlyStars > 0) {
      buttons.push([{ text: `👑 Subscribe Yearly (${pricing.yearlyStars} Stars)`, callback_data: 'ads:sub:yearly' }]);
    }

    return sendHtml(
      `💎 <b>PROMOTION SUBSCRIPTION PLANS</b>\n\n` +
        `• Your Active Plan: <b>${sub.planTier.toUpperCase()}</b> (${sub.status})\n` +
        (sub.expiresAt ? `• Expires: <code>${sub.expiresAt.toUTCString()}</code>\n` : '') +
        `\n<b>Available Tiers:</b>\n` +
        `1. 🆓 <b>Free Plan</b> — 0 ⭐\n` +
        `   • Up to 1 active campaign · 2 scheduled posts/day\n` +
        `2. ⚡ <b>Monthly Promotion Plan</b> — <b>${escapeHtml(pricing.monthlyLabel)}</b>\n` +
        `   • Up to 5 active campaigns · 10 scheduled posts/day · Full tracking\n` +
        `3. 👑 <b>Yearly Promotion Plan</b> — <b>${escapeHtml(pricing.yearlyLabel)}</b>\n` +
        `   • Up to 20 active campaigns · 30 scheduled posts/day · Priority review\n\n` +
        `<i>Payments settle exclusively via verified Telegram Stars (XTR) confirmation.</i>`,
      buttons.length > 0 ? { inline_keyboard: buttons } : undefined
    );
  }

  if (command === 'adnotifications') {
    let [prefs] = await db
      .select()
      .from(promoNotificationPrefs)
      .where(eq(promoNotificationPrefs.telegramUserId, userId))
      .limit(1);

    if (!prefs) {
      [prefs] = await db
        .insert(promoNotificationPrefs)
        .values({ telegramUserId: userId })
        .onConflictDoNothing()
        .returning();
      if (!prefs) {
        [prefs] = await db
          .select()
          .from(promoNotificationPrefs)
          .where(eq(promoNotificationPrefs.telegramUserId, userId))
          .limit(1);
      }
    }

    const keyArg = (args[0] || '').toLowerCase();
    const valArg = (args[1] || '').toLowerCase();
    const mapKey: Record<string, PromoNotificationKind> = {
      approval: 'campaignApproval',
      bookings: 'bookingUpdates',
      payments: 'paymentAlerts',
      completion: 'completionReports',
      failures: 'failureAlerts',
      expiry: 'expiryReminders',
    };
    if (keyArg && mapKey[keyArg] && (valArg === 'on' || valArg === 'off')) {
      const enabled = valArg === 'on';
      const field = mapKey[keyArg];
      [prefs] = await db
        .update(promoNotificationPrefs)
        .set({ [field]: enabled, updatedAt: new Date() })
        .where(eq(promoNotificationPrefs.telegramUserId, userId))
        .returning();
    }

    const badge = (b: boolean) => (b ? '✅ ON' : '⚪ OFF');
    return sendHtml(
      `🔔 <b>AD &amp; PROMOTION NOTIFICATIONS</b>\n\n` +
        `• Campaign Approval (<code>approval</code>): ${badge(prefs.campaignApproval)}\n` +
        `• Booking Updates (<code>bookings</code>): ${badge(prefs.bookingUpdates)}\n` +
        `• Payment Alerts (<code>payments</code>): ${badge(prefs.paymentAlerts)}\n` +
        `• Completion Reports (<code>completion</code>): ${badge(prefs.completionReports)}\n` +
        `• Delivery Failure Alerts (<code>failures</code>): ${badge(prefs.failureAlerts)}\n` +
        `• Subscription Expiry Reminders (<code>expiry</code>): ${badge(prefs.expiryReminders)}\n\n` +
        `Toggle any option: <code>/adnotifications failures off</code>`,
      {
        inline_keyboard: [
          [
            { text: `Approval: ${prefs.campaignApproval ? 'ON' : 'OFF'}`, callback_data: 'ads:notif:campaignApproval' },
            { text: `Bookings: ${prefs.bookingUpdates ? 'ON' : 'OFF'}`, callback_data: 'ads:notif:bookingUpdates' },
          ],
          [
            { text: `Payments: ${prefs.paymentAlerts ? 'ON' : 'OFF'}`, callback_data: 'ads:notif:paymentAlerts' },
            { text: `Failures: ${prefs.failureAlerts ? 'ON' : 'OFF'}`, callback_data: 'ads:notif:failureAlerts' },
          ],
        ],
      }
    );
  }

  // ==========================================================
  // SECTION 5 & 10: ADMIN CONTROL & ANALYTICS (STRICTLY ADMIN/OWNER ONLY)
  // ==========================================================

  if (!isAdmin) {
    return sendHtml(
      '⛔ <b>Admin Authorization Required</b>\nOnly authorized bot administrators and owners can use this ads administration command.'
    );
  }

  if (command === 'adsadmin') {
    const [adAgg, campAgg, revAgg, repAgg] = await Promise.all([
      db
        .select({
          total: sql<number>`count(*)::int`,
          pending: sql<number>`count(*) filter (where ${promoAdvertisements.status} = 'pending_review')::int`,
          approved: sql<number>`count(*) filter (where ${promoAdvertisements.status} = 'approved')::int`,
        })
        .from(promoAdvertisements),
      db
        .select({
          total: sql<number>`count(*)::int`,
          active: sql<number>`count(*) filter (where ${promoCampaigns.status} = 'active')::int`,
          pending: sql<number>`count(*) filter (where ${promoCampaigns.status} = 'pending_approval')::int`,
        })
        .from(promoCampaigns),
      db
        .select({
          stars: sql<number>`coalesce(sum(case when ${telegramStarsPayments.status} = 'paid' and ${telegramStarsPayments.invoicePayload} like 'krish_ads_%' then ${telegramStarsPayments.starsAmount} else 0 end), 0)::int`,
        })
        .from(telegramStarsPayments),
      db
        .select({
          open: sql<number>`count(*) filter (where ${promoReportsAppeals.status} = 'open')::int`,
        })
        .from(promoReportsAppeals),
    ]);

    return sendHtml(
      `🛡️ <b>TELEGRAM ADS ADMIN CONTROL CENTER</b>\n\n` +
        `• Ads: <b>${adAgg[0]?.total ?? 0}</b> total · <b>${adAgg[0]?.pending ?? 0}</b> pending · <b>${adAgg[0]?.approved ?? 0}</b> approved\n` +
        `• Campaigns: <b>${campAgg[0]?.total ?? 0}</b> total · <b>${campAgg[0]?.active ?? 0}</b> active · <b>${campAgg[0]?.pending ?? 0}</b> pending\n` +
        `• Confirmed Ads Revenue: <b>${(revAgg[0]?.stars ?? 0).toLocaleString()} ⭐</b>\n` +
        `• Open Reports/Appeals: <b>${repAgg[0]?.open ?? 0}</b>\n\n` +
        `<b>Admin Commands:</b>\n` +
        `• <code>/pendingads</code> · <code>/approvead &lt;id&gt;</code> · <code>/rejectad &lt;id&gt; [reason]</code>\n` +
        `• <code>/addpackage</code> · <code>/editpackage</code> · <code>/removepackage</code> · <code>/setadprice</code>\n` +
        `• <code>/allcampaigns</code> · <code>/adanalytics</code> · <code>/adsettings</code>\n` +
        `• <code>/adadminstats</code> · <code>/revenue</code> · <code>/activeadvertisers</code> · <code>/topcampaigns</code> · <code>/failedcampaigns</code> · <code>/exportads</code>`,
      {
        inline_keyboard: [
          [
            { text: `⏳ Pending Ads (${adAgg[0]?.pending ?? 0})`, callback_data: 'ads:admin:pending' },
            { text: '📊 Analytics', callback_data: 'ads:admin:analytics' },
          ],
        ],
      }
    );
  }

  if (command === 'addpackage') {
    const p = rawArgsText.split('|').map((s) => s.trim());
    const slug = (p[0] || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const name = p[1] || '';
    const audienceLabel = p[2] || name;
    const reachMin = Math.max(100, Number(p[3]) || 1000);
    const priceStars = Math.max(0, Number(p[4]) || 0);
    const durationDays = Math.max(1, Number(p[5]) || 7);
    const maxPosts = Math.max(1, Number(p[6]) || 5);
    const description = p[7] || `Genuine scheduled promotion package for ${audienceLabel}.`;

    if (!slug || !name) {
      return sendHtml(
        `⚠️ <b>Usage:</b>\n<code>/addpackage slug | Name | Audience Label | MinReach | PriceStars | Days | MaxPosts | Description</code>\nExample: <code>/addpackage 100k | 100K+ Audience | 100K+ Audience | 100000 | 2500 | 30 | 50 | Flagship network reach</code>`
      );
    }

    const [created] = await db
      .insert(promoPackages)
      .values({
        slug,
        name: name.slice(0, 80),
        audienceLabel: audienceLabel.slice(0, 80),
        targetReachMin: reachMin,
        priceStars,
        priceLabel: priceStars > 0 ? `${priceStars} ⭐` : 'Contact Admin',
        durationDays,
        maxPosts,
        description: description.slice(0, 300),
        isActive: true,
        updatedBy: userId,
      })
      .onConflictDoUpdate({
        target: promoPackages.slug,
        set: {
          name: name.slice(0, 80),
          audienceLabel: audienceLabel.slice(0, 80),
          targetReachMin: reachMin,
          priceStars,
          priceLabel: priceStars > 0 ? `${priceStars} ⭐` : 'Contact Admin',
          durationDays,
          maxPosts,
          description: description.slice(0, 300),
          isActive: true,
          updatedBy: userId,
          updatedAt: new Date(),
        },
      })
      .returning();

    return sendHtml(
      `✅ <b>PROMOTION PACKAGE SAVED</b>\n\n` +
        `• Slug: <code>${escapeHtml(created.slug)}</code>\n` +
        `• Name: <b>${escapeHtml(created.name)}</b>\n` +
        `• Price: <b>${created.priceStars > 0 ? `${created.priceStars} ⭐` : escapeHtml(created.priceLabel)}</b>\n` +
        `• Duration: <b>${created.durationDays}d</b> · Max Posts: <b>${created.maxPosts}</b>`
    );
  }

  if (command === 'editpackage') {
    const p = rawArgsText.split('|').map((s) => s.trim());
    const slug = (p[0] || '').toLowerCase();
    const field = (p[1] || '').toLowerCase();
    const val = p.slice(2).join(' | ').trim();
    if (!slug || !field || !val) {
      return sendHtml(
        `⚠️ <b>Usage:</b> <code>/editpackage &lt;slug&gt; | &lt;name|price|days|posts|desc|active&gt; | &lt;value&gt;</code>`
      );
    }
    const [pkg] = await db.select().from(promoPackages).where(eq(promoPackages.slug, slug)).limit(1);
    if (!pkg) return sendHtml(`❌ Package <code>${escapeHtml(slug)}</code> not found.`);

    const patch: Partial<typeof promoPackages.$inferInsert> = { updatedBy: userId, updatedAt: new Date() };
    if (field === 'name') {
      patch.name = val.slice(0, 80);
      patch.audienceLabel = val.slice(0, 80);
    } else if (field === 'price' || field === 'stars') {
      const stars = Math.max(0, Math.round(Number(val) || 0));
      patch.priceStars = stars;
      patch.priceLabel = stars > 0 ? `${stars} ⭐` : 'Contact Admin';
    } else if (field === 'days' || field === 'duration') {
      patch.durationDays = Math.max(1, Math.round(Number(val) || 7));
    } else if (field === 'posts' || field === 'maxposts') {
      patch.maxPosts = Math.max(1, Math.round(Number(val) || 5));
    } else if (field === 'desc' || field === 'description') {
      patch.description = val.slice(0, 300);
    } else if (field === 'active') {
      patch.isActive = /^(true|yes|1|on)$/i.test(val);
    } else {
      return sendHtml('❌ Unknown field. Use <code>name</code>, <code>price</code>, <code>days</code>, <code>posts</code>, <code>desc</code>, or <code>active</code>.');
    }

    await db.update(promoPackages).set(patch).where(eq(promoPackages.id, pkg.id));
    return sendHtml(`✅ Updated package <code>${escapeHtml(slug)}</code> (<b>${escapeHtml(field)}</b> = <code>${escapeHtml(val)}</code>).`);
  }

  if (command === 'removepackage') {
    const slug = (args[0] || '').toLowerCase();
    if (!slug) return sendHtml('⚠️ Usage: <code>/removepackage &lt;slug&gt;</code>');
    const updated = await db
      .update(promoPackages)
      .set({ isActive: false, updatedBy: userId, updatedAt: new Date() })
      .where(eq(promoPackages.slug, slug))
      .returning();
    if (updated.length === 0) return sendHtml(`❌ Package <code>${escapeHtml(slug)}</code> not found.`);
    return sendHtml(`🗑️ Promotion package <code>${escapeHtml(slug)}</code> has been deactivated.`);
  }

  if (command === 'setadprice') {
    const target = (args[0] || '').toLowerCase();
    const stars = Number(args[1]);
    const customLabel = args.slice(2).join(' ').trim();
    if (!target || !Number.isFinite(stars) || stars < 0) {
      return sendHtml(
        `⚠️ <b>Usage:</b>\n` +
          `• <code>/setadprice &lt;package_slug&gt; &lt;stars&gt; [label]</code>\n` +
          `• <code>/setadprice monthly &lt;stars&gt;</code>\n` +
          `• <code>/setadprice yearly &lt;stars&gt;</code>`
      );
    }
    const cleanStars = Math.round(stars);
    if (target === 'monthly' || target === 'yearly') {
      await saveAdsGlobalSettings(
        target === 'monthly'
          ? { monthlyPromoStars: cleanStars, monthlyPromoLabel: customLabel || `${cleanStars} ⭐ / month` }
          : { yearlyPromoStars: cleanStars, yearlyPromoLabel: customLabel || `${cleanStars} ⭐ / year` },
        userId
      );
      return sendHtml(`✅ Updated <b>${target.toUpperCase()} Promotion Plan</b> price to <b>${cleanStars} ⭐</b>.`);
    }

    const updated = await db
      .update(promoPackages)
      .set({
        priceStars: cleanStars,
        priceLabel: customLabel || (cleanStars > 0 ? `${cleanStars} ⭐` : 'Contact Admin'),
        updatedBy: userId,
        updatedAt: new Date(),
      })
      .where(eq(promoPackages.slug, target))
      .returning();
    if (updated.length === 0) return sendHtml(`❌ Package <code>${escapeHtml(target)}</code> not found.`);
    return sendHtml(`✅ Updated package <code>${escapeHtml(target)}</code> price to <b>${cleanStars > 0 ? `${cleanStars} ⭐` : 'Contact Admin'}</b>.`);
  }

  if (command === 'pendingads') {
    const rows = await db
      .select()
      .from(promoAdvertisements)
      .where(eq(promoAdvertisements.status, 'pending_review'))
      .orderBy(promoAdvertisements.createdAt)
      .limit(12);

    if (rows.length === 0) {
      return sendHtml('✅ <b>PENDING ADS QUEUE</b>\n\nNo advertisements waiting for review.');
    }

    const lines = [`⏳ <b>PENDING ADVERTISEMENTS (${rows.length})</b>`, ''];
    const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
    for (const a of rows) {
      lines.push(
        `• <b>#${a.id} — ${escapeHtml(a.title)}</b> (${escapeHtml(a.mediaType.toUpperCase())})\n` +
          `  Advertiser: <code>${escapeHtml(a.advertiserTelegramId)}</code> · Safety: <b>${a.safetyScore}/100</b>\n` +
          `  Copy: ${escapeHtml(a.bodyText.slice(0, 90))}`
      );
      keyboard.push([
        { text: `✅ Approve #${a.id}`, callback_data: `ads:admin:approve:${a.id}` },
        { text: `❌ Reject #${a.id}`, callback_data: `ads:admin:reject:${a.id}` },
      ]);
    }
    lines.push('', 'Or run <code>/approvead &lt;id&gt;</code> / <code>/rejectad &lt;id&gt; &lt;reason&gt;</code>.');
    return sendHtml(lines.join('\n'), { inline_keyboard: keyboard.slice(0, 8) });
  }

  if (command === 'approvead') {
    const adId = Number(args[0]);
    if (!Number.isInteger(adId) || adId <= 0) {
      return sendHtml('⚠️ Usage: <code>/approvead &lt;ad_id&gt;</code>');
    }
    const [ad] = await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, adId)).limit(1);
    if (!ad) return sendHtml(`❌ Advertisement <code>#${adId}</code> not found.`);

    const now = new Date();
    await db
      .update(promoAdvertisements)
      .set({
        status: 'approved',
        rejectionReason: null,
        reviewedBy: userId,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(eq(promoAdvertisements.id, ad.id));

    // Activate any pending campaigns linked to this ad whose payment is satisfied (paid or free_plan)
    const activatedCampaigns = await db
      .update(promoCampaigns)
      .set({
        status: 'active',
        approvedBy: userId,
        approvedAt: now,
        nextRunAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(promoCampaigns.adId, ad.id),
          eq(promoCampaigns.status, 'pending_approval'),
          inArray(promoCampaigns.paymentStatus, ['paid', 'free_plan'])
        )
      )
      .returning();

    await writeAuditLog({
      action: 'promo_ad_approved',
      targetType: 'promo_advertisement',
      targetId: String(ad.id),
      status: 'success',
      details: { reviewedBy: userId, activatedCampaignIds: activatedCampaigns.map((c) => c.id) },
    }).catch(() => {});

    await sendPromoNotification({
      telegramUserId: ad.advertiserTelegramId,
      kind: 'campaignApproval',
      text:
        `✅ <b>ADVERTISEMENT APPROVED (#${ad.id})</b>\n\n` +
        `• Title: <b>${escapeHtml(ad.title)}</b>\n` +
        `• Activated Campaigns: <b>${activatedCampaigns.length}</b>\n` +
        `Your approved promotion is now eligible for scheduled delivery to authorized destinations.`,
    });

    return sendHtml(
      `✅ <b>APPROVED AD #${ad.id}</b> (<b>${escapeHtml(ad.title)}</b>)\n` +
        `• Activated Eligible Campaigns: <b>${activatedCampaigns.length}</b>`
    );
  }

  if (command === 'rejectad') {
    const adId = Number(args[0]);
    const reason = args.slice(1).join(' ').trim() || 'Does not meet advertising quality and safety policy.';
    if (!Number.isInteger(adId) || adId <= 0) {
      return sendHtml('⚠️ Usage: <code>/rejectad &lt;ad_id&gt; [reason]</code>');
    }
    const [ad] = await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, adId)).limit(1);
    if (!ad) return sendHtml(`❌ Advertisement <code>#${adId}</code> not found.`);

    const now = new Date();
    await db
      .update(promoAdvertisements)
      .set({
        status: 'rejected',
        rejectionReason: reason.slice(0, 300),
        reviewedBy: userId,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(eq(promoAdvertisements.id, ad.id));

    await db
      .update(promoCampaigns)
      .set({
        status: 'rejected',
        rejectionReason: reason.slice(0, 300),
        updatedAt: now,
      })
      .where(and(eq(promoCampaigns.adId, ad.id), inArray(promoCampaigns.status, ['pending_approval', 'active'])));

    await writeAuditLog({
      action: 'promo_ad_rejected',
      targetType: 'promo_advertisement',
      targetId: String(ad.id),
      status: 'success',
      details: { reviewedBy: userId, reason },
    }).catch(() => {});

    await sendPromoNotification({
      telegramUserId: ad.advertiserTelegramId,
      kind: 'campaignApproval',
      text:
        `❌ <b>ADVERTISEMENT REJECTED (#${ad.id})</b>\n\n` +
        `• Title: <b>${escapeHtml(ad.title)}</b>\n` +
        `• Reason: ${escapeHtml(reason)}\n\n` +
        `You may edit the ad via <code>/editad ${ad.id} | ...</code> or submit an appeal with <code>/appealad ${ad.id} | reason</code>.`,
    });

    return sendHtml(`❌ Rejected Ad <code>#${ad.id}</code>.\nReason: ${escapeHtml(reason)}`);
  }

  if (command === 'allcampaigns') {
    const page = Math.max(1, Number(args[0]) || 1);
    const pageSize = 10;
    const rows = await db
      .select()
      .from(promoCampaigns)
      .orderBy(desc(promoCampaigns.createdAt))
      .limit(pageSize + 1)
      .offset((page - 1) * pageSize);

    const hasNext = rows.length > pageSize;
    const slice = rows.slice(0, pageSize);
    if (slice.length === 0) return sendHtml('📋 <b>ALL CAMPAIGNS</b>\n\nNo campaigns found.');

    const lines = [`📋 <b>ALL CAMPAIGNS (Page ${page})</b>`, ''];
    for (const c of slice) {
      lines.push(
        `• <b>#${c.id}</b> [${escapeHtml(c.status)}] — ${escapeHtml(c.title)}\n` +
          `  User: <code>${escapeHtml(c.advertiserTelegramId)}</code> · Sent: <b>${c.deliveredCount}/${c.maxDeliveries}</b> · Fail: <b>${c.failedCount}</b> · Pay: <b>${escapeHtml(c.paymentStatus)}</b>`
      );
    }
    const nav: Array<{ text: string; callback_data: string }> = [];
    if (page > 1) nav.push({ text: '⬅️ Prev', callback_data: `ads:admin:allcamps:${page - 1}` });
    if (hasNext) nav.push({ text: 'Next ➡️', callback_data: `ads:admin:allcamps:${page + 1}` });
    return sendHtml(lines.join('\n'), nav.length ? { inline_keyboard: [nav] } : undefined);
  }

  if (command === 'adanalytics' || command === 'adadminstats') {
    const [adAgg, campAgg, delAgg, clickAgg, bookAgg] = await Promise.all([
      db
        .select({
          total: sql<number>`count(*)::int`,
          approved: sql<number>`count(*) filter (where ${promoAdvertisements.status} = 'approved')::int`,
          pending: sql<number>`count(*) filter (where ${promoAdvertisements.status} = 'pending_review')::int`,
          rejected: sql<number>`count(*) filter (where ${promoAdvertisements.status} = 'rejected')::int`,
        })
        .from(promoAdvertisements),
      db
        .select({
          total: sql<number>`count(*)::int`,
          active: sql<number>`count(*) filter (where ${promoCampaigns.status} = 'active')::int`,
          completed: sql<number>`count(*) filter (where ${promoCampaigns.status} = 'completed')::int`,
          reach: sql<number>`coalesce(sum(${promoCampaigns.verifiedReachTotal}), 0)::int`,
        })
        .from(promoCampaigns),
      db
        .select({
          sent: sql<number>`count(*) filter (where ${promoDeliveryLogs.status} = 'sent')::int`,
          failed: sql<number>`count(*) filter (where ${promoDeliveryLogs.status} = 'failed')::int`,
        })
        .from(promoDeliveryLogs),
      db
        .select({
          clicks: sql<number>`count(*) filter (where ${promoClickEvents.eventType} = 'click')::int`,
          conversions: sql<number>`count(*) filter (where ${promoClickEvents.eventType} = 'conversion')::int`,
        })
        .from(promoClickEvents),
      db
        .select({
          total: sql<number>`count(*)::int`,
          approved: sql<number>`count(*) filter (where ${promoBookings.status} = 'approved')::int`,
        })
        .from(promoBookings),
    ]);

    const sent = delAgg[0]?.sent ?? 0;
    const failed = delAgg[0]?.failed ?? 0;
    const rate = sent + failed > 0 ? ((sent / (sent + failed)) * 100).toFixed(1) : '0.0';

    return sendHtml(
      `📊 <b>ADS PLATFORM ANALYTICS (VERIFIED DB DATA)</b>\n\n` +
        `• Advertisements: <b>${adAgg[0]?.total ?? 0}</b> (✅ ${adAgg[0]?.approved ?? 0} · ⏳ ${adAgg[0]?.pending ?? 0} · ❌ ${adAgg[0]?.rejected ?? 0})\n` +
        `• Campaigns: <b>${campAgg[0]?.total ?? 0}</b> (🟢 ${campAgg[0]?.active ?? 0} active · 🏁 ${campAgg[0]?.completed ?? 0} completed)\n` +
        `• Deliveries: <b>${sent}</b> sent · <b>${failed}</b> failed (<b>${rate}%</b> success)\n` +
        `• Verified Reach: <b>${(campAgg[0]?.reach ?? 0).toLocaleString()}</b>\n` +
        `• Measured Clicks: <b>${(clickAgg[0]?.clicks ?? 0).toLocaleString()}</b> · Conversions: <b>${(clickAgg[0]?.conversions ?? 0).toLocaleString()}</b>\n` +
        `• Bookings: <b>${bookAgg[0]?.total ?? 0}</b> total · <b>${bookAgg[0]?.approved ?? 0}</b> approved`
    );
  }

  if (command === 'adsettings') {
    const key = (args[0] || '').toLowerCase();
    const val = args.slice(1).join(' ').trim();
    let settings = await getAdsGlobalSettings();

    if (key && val) {
      if (key === 'scheduler') {
        settings = await saveAdsGlobalSettings({ schedulerEnabled: /^(on|true|1|yes)$/i.test(val) }, userId);
      } else if (key === 'timezone') {
        if (!isValidTimezone(val)) return sendHtml('❌ Invalid IANA timezone (e.g. <code>Asia/Kolkata</code> or <code>UTC</code>).');
        settings = await saveAdsGlobalSettings({ defaultTimezone: val }, userId);
      } else if (key === 'mininterval') {
        const mins = Math.max(15, Math.min(1440, Math.round(Number(val) || 30)));
        settings = await saveAdsGlobalSettings({ minIntervalMinutes: mins }, userId);
      } else if (key === 'contact') {
        settings = await saveAdsGlobalSettings({ adminContact: val.slice(0, 80) }, userId);
      } else if (key === 'safety') {
        settings = await saveAdsGlobalSettings({ strictSafetyModeration: /^(on|true|1|yes)$/i.test(val) }, userId);
      } else {
        return sendHtml('❌ Unknown setting. Supported: <code>scheduler</code>, <code>timezone</code>, <code>mininterval</code>, <code>contact</code>, <code>safety</code>.');
      }
    }

    return sendHtml(
      `⚙️ <b>ADS SYSTEM SETTINGS</b>\n\n` +
        `• Scheduler: <b>${settings.schedulerEnabled ? 'ENABLED' : 'PAUSED'}</b>\n` +
        `• Default Timezone: <code>${escapeHtml(settings.defaultTimezone)}</code>\n` +
        `• Min Interval: <b>${settings.minIntervalMinutes} min</b>\n` +
        `• Max Retries: <b>${settings.maxRetriesPerDelivery}</b>\n` +
        `• Strict Safety Moderation: <b>${settings.strictSafetyModeration ? 'ON' : 'OFF'}</b>\n` +
        `• Pricing Contact: <b>${escapeHtml(settings.adminContact)}</b>\n\n` +
        `Update: <code>/adsettings timezone Asia/Kolkata</code> or <code>/adsettings scheduler on|off</code>`
    );
  }

  if (command === 'revenue') {
    const [starsAgg] = await db
      .select({
        adsStars: sql<number>`coalesce(sum(case when ${telegramStarsPayments.status} = 'paid' and ${telegramStarsPayments.invoicePayload} like 'krish_ads_%' then ${telegramStarsPayments.starsAmount} else 0 end), 0)::int`,
        adsTxCount: sql<number>`count(*) filter (where ${telegramStarsPayments.status} = 'paid' and ${telegramStarsPayments.invoicePayload} like 'krish_ads_%')::int`,
        pendingCount: sql<number>`count(*) filter (where ${telegramStarsPayments.status} = 'pending' and ${telegramStarsPayments.invoicePayload} like 'krish_ads_%')::int`,
        allConfirmedStars: sql<number>`coalesce(sum(case when ${telegramStarsPayments.status} = 'paid' then ${telegramStarsPayments.starsAmount} else 0 end), 0)::int`,
      })
      .from(telegramStarsPayments);

    return sendHtml(
      `💰 <b>VERIFIED PROMOTION REVENUE</b>\n\n` +
        `• Confirmed Ads &amp; Promo Stars: <b>${(starsAgg?.adsStars ?? 0).toLocaleString()} ⭐</b> (${starsAgg?.adsTxCount ?? 0} verified payments)\n` +
        `• Pending/Unpaid Invoices: <b>${starsAgg?.pendingCount ?? 0}</b> <i>(excluded from revenue)</i>\n` +
        `• Total Platform Verified Stars: <b>${(starsAgg?.allConfirmedStars ?? 0).toLocaleString()} ⭐</b>`
    );
  }

  if (command === 'activeadvertisers') {
    const rows = await db
      .select({
        advertiserId: promoCampaigns.advertiserTelegramId,
        campaigns: sql<number>`count(*)::int`,
        delivered: sql<number>`coalesce(sum(${promoCampaigns.deliveredCount}), 0)::int`,
        starsPaid: sql<number>`coalesce(sum(${promoCampaigns.starsPaid}), 0)::int`,
      })
      .from(promoCampaigns)
      .groupBy(promoCampaigns.advertiserTelegramId)
      .orderBy(desc(sql`count(*)`))
      .limit(15);

    if (rows.length === 0) return sendHtml('👥 <b>ACTIVE ADVERTISERS</b>\n\nNo advertisers recorded yet.');

    const lines = [`👥 <b>ACTIVE ADVERTISERS (${rows.length})</b>`, ''];
    rows.forEach((r, idx) => {
      lines.push(
        `${idx + 1}. <code>${escapeHtml(r.advertiserId)}</code> — <b>${r.campaigns}</b> campaign(s) · <b>${r.delivered}</b> posts · <b>${r.starsPaid} ⭐</b>`
      );
    });
    return sendHtml(lines.join('\n'));
  }

  if (command === 'topcampaigns') {
    const rows = await db
      .select()
      .from(promoCampaigns)
      .orderBy(desc(promoCampaigns.verifiedReachTotal), desc(promoCampaigns.deliveredCount))
      .limit(10);

    if (rows.length === 0) return sendHtml('🏆 <b>TOP CAMPAIGNS</b>\n\nNo campaigns recorded yet.');
    const lines = ['🏆 <b>TOP PERFORMING CAMPAIGNS</b>', ''];
    rows.forEach((c, idx) => {
      lines.push(
        `${idx + 1}. <b>#${c.id} — ${escapeHtml(c.title)}</b>\n` +
          `   Reach: <b>${c.verifiedReachTotal.toLocaleString()}</b> · Sent: <b>${c.deliveredCount}</b> · Clicks: <b>${c.clickCount}</b>`
      );
    });
    return sendHtml(lines.join('\n'));
  }

  if (command === 'failedcampaigns') {
    const rows = await db
      .select()
      .from(promoCampaigns)
      .where(sql`${promoCampaigns.failedCount} > 0`)
      .orderBy(desc(promoCampaigns.failedCount), desc(promoCampaigns.updatedAt))
      .limit(10);

    if (rows.length === 0) {
      return sendHtml('✅ <b>FAILED CAMPAIGNS</b>\n\nNo campaign delivery failures recorded.');
    }
    const lines = ['⚠️ <b>CAMPAIGNS WITH DELIVERY FAILURES</b>', ''];
    for (const c of rows) {
      lines.push(
        `• <b>#${c.id} — ${escapeHtml(c.title)}</b>\n` +
          `  Failed: <b>${c.failedCount}</b> · Delivered: <b>${c.deliveredCount}</b> · Status: <b>${escapeHtml(c.status)}</b>`
      );
    }
    return sendHtml(lines.join('\n'));
  }

  if (command === 'exportads') {
    const rows = await db
      .select()
      .from(promoCampaigns)
      .orderBy(desc(promoCampaigns.createdAt))
      .limit(500);

    const escapeCsv = (v: unknown) => {
      const raw = String(v ?? '');
      const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };

    const header = [
      'campaign_id',
      'ad_id',
      'advertiser_telegram_id',
      'title',
      'status',
      'payment_status',
      'stars_paid',
      'delivered_count',
      'failed_count',
      'verified_reach_total',
      'click_count',
      'conversion_count',
      'created_at',
    ].join(',');
    const csvLines = [
      header,
      ...rows.map((r) =>
        [
          r.id,
          r.adId,
          r.advertiserTelegramId,
          r.title,
          r.status,
          r.paymentStatus,
          r.starsPaid,
          r.deliveredCount,
          r.failedCount,
          r.verifiedReachTotal,
          r.clickCount,
          r.conversionCount,
          r.createdAt.toISOString(),
        ]
          .map(escapeCsv)
          .join(',')
      ),
    ];

    const buf = Buffer.from(csvLines.join('\n'), 'utf8');
    const docRes = await sendTelegramDocumentBuffer({
      chatId,
      content: buf,
      filename: `krish_ads_export_${new Date().toISOString().slice(0, 10)}.csv`,
      mimeType: 'text/csv',
      caption: `📄 Exported <b>${rows.length}</b> campaign record(s) from PostgreSQL.`,
      parseMode: 'HTML',
      replyToMessageId: replyTo,
    });
    if (docRes.ok) {
      return { handled: true, failed: false, reason: 'ads_exportads_doc', command, replyMessageId: docRes.messageId };
    }
    return sendHtml(
      `📄 <b>ADS EXPORT READY (${rows.length} campaigns)</b>\nDocument delivery unavailable (${escapeHtml(docRes.error)}). Admin API export: <code>GET /api/ads/admin/export</code>.`
    );
  }

  return { handled: false, failed: false, reason: 'unhandled_promo_core', command };
}

// ============================================================
// CALLBACK QUERY HANDLER FOR ads:* INTERACTIONS
// ============================================================

export async function handlePromoCoreCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('ads:')) {
    return { handled: false, reason: 'not_ads_callback' };
  }

  await ensurePromoAdsTables();
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  const userId = String(callback.from.id);
  const username = callback.from.username || null;
  const isAdmin = await isAdsAdminOrOwner(callback.from.id);

  if (!chatId || !messageId) {
    await answerTelegramCallbackQuery(callback.id, 'Panel expired.', true);
    return { handled: true, reason: 'ads_cb_missing_msg' };
  }

  const parts = data.split(':');
  const action = parts[1];

  if (action === 'packages') {
    const pkgs = await db
      .select()
      .from(promoPackages)
      .where(eq(promoPackages.isActive, true))
      .orderBy(promoPackages.sortOrder);
    const text =
      `📦 <b>PROMOTION PACKAGES</b>\n\n` +
      pkgs
        .map(
          (p) =>
            `➤ <b>${escapeHtml(p.name)}</b> (<code>${escapeHtml(p.slug)}</code>) — ${
              p.priceStars > 0 ? `<b>${p.priceStars} ⭐</b>` : escapeHtml(p.priceLabel)
            } · ${p.durationDays}d · ${p.maxPosts} posts`
        )
        .join('\n') +
      `\n\nRun <code>/promote &lt;slug&gt; | &lt;ad_id&gt;</code> to launch a campaign.`;
    await editTelegramMessageText({ chatId, messageId, parseMode: 'HTML', text });
    await answerTelegramCallbackQuery(callback.id, 'Packages loaded', false);
    return { handled: true, reason: 'ads_cb_packages' };
  }

  if (action === 'plans') {
    const pricing = await getPromoPricingSummary();
    const buttons: Array<Array<{ text: string; callback_data: string }>> = [];
    if (pricing.monthlyStars > 0) {
      buttons.push([{ text: `⭐ Monthly (${pricing.monthlyStars} Stars)`, callback_data: 'ads:sub:monthly' }]);
    }
    if (pricing.yearlyStars > 0) {
      buttons.push([{ text: `👑 Yearly (${pricing.yearlyStars} Stars)`, callback_data: 'ads:sub:yearly' }]);
    }
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text:
        `💎 <b>PROMOTION SUBSCRIPTION PLANS</b>\n\n` +
        `• 🆓 <b>Free Plan:</b> 1 active campaign · 2 posts/day\n` +
        `• ⚡ <b>Monthly Plan:</b> ${escapeHtml(pricing.monthlyLabel)} · 5 active campaigns\n` +
        `• 👑 <b>Yearly Plan:</b> ${escapeHtml(pricing.yearlyLabel)} · 20 active campaigns`,
      replyMarkup: buttons.length ? { inline_keyboard: buttons } : undefined,
    });
    await answerTelegramCallbackQuery(callback.id, 'Plans loaded', false);
    return { handled: true, reason: 'ads_cb_plans' };
  }

  if (action === 'sub' && (parts[2] === 'monthly' || parts[2] === 'yearly')) {
    const pricing = await getPromoPricingSummary();
    const stars = parts[2] === 'yearly' ? pricing.yearlyStars : pricing.monthlyStars;
    if (stars <= 0) {
      await answerTelegramCallbackQuery(callback.id, 'Admin has not set Stars price for this plan yet.', true);
      return { handled: true, reason: 'ads_cb_sub_no_price' };
    }
    const inv = await createPromoStarsInvoice({
      chatId,
      telegramUserId: userId,
      username,
      starsAmount: stars,
      title: `KRISH Promo ${parts[2] === 'yearly' ? 'Yearly' : 'Monthly'}`,
      description: `KRISH GROUP RANKING PRO ${parts[2]} Promotion Subscription (${stars} Telegram Stars).`,
      payloadPrefix: `krish_ads_sub_${parts[2]}`,
    });
    await answerTelegramCallbackQuery(
      callback.id,
      inv.ok ? 'Telegram Stars invoice sent!' : `Invoice failed: ${inv.error}`,
      !inv.ok
    );
    return { handled: true, reason: inv.ok ? 'ads_cb_sub_invoice' : 'ads_cb_sub_invoice_failed' };
  }

  if (action === 'paycamp') {
    const campId = Number(parts[2]);
    const [camp] = await db.select().from(promoCampaigns).where(eq(promoCampaigns.id, campId)).limit(1);
    if (!camp || (camp.advertiserTelegramId !== userId && !isAdmin)) {
      await answerTelegramCallbackQuery(callback.id, 'Campaign not found.', true);
      return { handled: true, reason: 'ads_cb_paycamp_missing' };
    }
    if (camp.paymentStatus === 'paid') {
      await answerTelegramCallbackQuery(callback.id, 'Campaign is already paid.', true);
      return { handled: true, reason: 'ads_cb_paycamp_paid' };
    }
    const [pkg] = camp.packageId
      ? await db.select().from(promoPackages).where(eq(promoPackages.id, camp.packageId)).limit(1)
      : [undefined];
    const stars = pkg?.priceStars ?? 0;
    if (stars <= 0) {
      await answerTelegramCallbackQuery(callback.id, 'Contact admin for pricing on this package.', true);
      return { handled: true, reason: 'ads_cb_paycamp_no_price' };
    }
    const inv = await createPromoStarsInvoice({
      chatId,
      telegramUserId: userId,
      username,
      starsAmount: stars,
      title: `Campaign #${camp.id} (${pkg?.name || 'Promo'})`,
      description: `Promotion campaign #${camp.id} across authorized channels (${stars} Stars).`,
      payloadPrefix: `krish_ads_camp_${camp.id}`,
    });
    await answerTelegramCallbackQuery(
      callback.id,
      inv.ok ? 'Stars invoice sent!' : `Invoice error: ${inv.error}`,
      !inv.ok
    );
    return { handled: true, reason: 'ads_cb_paycamp' };
  }

  if (action === 'pausecamp' || action === 'resumecamp') {
    const campId = Number(parts[2]);
    const [camp] = await db.select().from(promoCampaigns).where(eq(promoCampaigns.id, campId)).limit(1);
    if (!camp || (!isAdmin && camp.advertiserTelegramId !== userId)) {
      await answerTelegramCallbackQuery(callback.id, 'Access denied.', true);
      return { handled: true, reason: 'ads_cb_camp_denied' };
    }
    if (action === 'pausecamp') {
      await db.update(promoCampaigns).set({ status: 'paused', updatedAt: new Date() }).where(eq(promoCampaigns.id, campId));
      await answerTelegramCallbackQuery(callback.id, `Campaign #${campId} paused.`, false);
    } else {
      if (camp.status !== 'paused') {
        await answerTelegramCallbackQuery(callback.id, `Cannot resume campaign in status: ${camp.status}`, true);
        return { handled: true, reason: 'ads_cb_camp_resume_invalid' };
      }
      await db
        .update(promoCampaigns)
        .set({ status: 'active', nextRunAt: new Date(), updatedAt: new Date() })
        .where(eq(promoCampaigns.id, campId));
      await answerTelegramCallbackQuery(callback.id, `Campaign #${campId} resumed.`, false);
    }
    return { handled: true, reason: `ads_cb_${action}` };
  }

  if (action === 'notif') {
    const kind = parts[2] as PromoNotificationKind;
    const validKinds: PromoNotificationKind[] = [
      'campaignApproval',
      'bookingUpdates',
      'paymentAlerts',
      'completionReports',
      'failureAlerts',
      'expiryReminders',
    ];
    if (!validKinds.includes(kind)) {
      await answerTelegramCallbackQuery(callback.id, 'Invalid notification toggle.', true);
      return { handled: true, reason: 'ads_cb_notif_invalid' };
    }
    let [prefs] = await db
      .select()
      .from(promoNotificationPrefs)
      .where(eq(promoNotificationPrefs.telegramUserId, userId))
      .limit(1);
    if (!prefs) {
      [prefs] = await db.insert(promoNotificationPrefs).values({ telegramUserId: userId }).returning();
    }
    const nextVal = !prefs[kind];
    await db
      .update(promoNotificationPrefs)
      .set({ [kind]: nextVal, updatedAt: new Date() })
      .where(eq(promoNotificationPrefs.telegramUserId, userId));
    await answerTelegramCallbackQuery(callback.id, `Updated: ${nextVal ? 'ON' : 'OFF'}`, false);
    return { handled: true, reason: 'ads_cb_notif_toggled' };
  }

  if (action === 'admin') {
    if (!isAdmin) {
      await answerTelegramCallbackQuery(callback.id, 'Admin authorization required.', true);
      return { handled: true, reason: 'ads_cb_admin_denied' };
    }
    const subAction = parts[2];
    const targetId = Number(parts[3]);
    if (subAction === 'approve' && Number.isInteger(targetId)) {
      const now = new Date();
      const [ad] = await db
        .update(promoAdvertisements)
        .set({ status: 'approved', rejectionReason: null, reviewedBy: userId, reviewedAt: now, updatedAt: now })
        .where(eq(promoAdvertisements.id, targetId))
        .returning();
      if (ad) {
        await db
          .update(promoCampaigns)
          .set({ status: 'active', approvedBy: userId, approvedAt: now, nextRunAt: now, updatedAt: now })
          .where(
            and(
              eq(promoCampaigns.adId, ad.id),
              eq(promoCampaigns.status, 'pending_approval'),
              inArray(promoCampaigns.paymentStatus, ['paid', 'free_plan'])
            )
          );
        await sendPromoNotification({
          telegramUserId: ad.advertiserTelegramId,
          kind: 'campaignApproval',
          text: `✅ Your Advertisement <b>#${ad.id} (${escapeHtml(ad.title)})</b> has been approved!`,
        });
      }
      await answerTelegramCallbackQuery(callback.id, `Approved Ad #${targetId}`, false);
      return { handled: true, reason: 'ads_cb_admin_approved' };
    }
    if (subAction === 'reject' && Number.isInteger(targetId)) {
      const now = new Date();
      const [ad] = await db
        .update(promoAdvertisements)
        .set({
          status: 'rejected',
          rejectionReason: 'Rejected by administrator during moderation review.',
          reviewedBy: userId,
          reviewedAt: now,
          updatedAt: now,
        })
        .where(eq(promoAdvertisements.id, targetId))
        .returning();
      if (ad) {
        await db
          .update(promoCampaigns)
          .set({ status: 'rejected', rejectionReason: 'Linked ad rejected.', updatedAt: now })
          .where(and(eq(promoCampaigns.adId, ad.id), eq(promoCampaigns.status, 'pending_approval')));
        await sendPromoNotification({
          telegramUserId: ad.advertiserTelegramId,
          kind: 'campaignApproval',
          text: `❌ Your Advertisement <b>#${ad.id} (${escapeHtml(ad.title)})</b> was rejected. Use /appealad to appeal.`,
        });
      }
      await answerTelegramCallbackQuery(callback.id, `Rejected Ad #${targetId}`, false);
      return { handled: true, reason: 'ads_cb_admin_rejected' };
    }
  }

  return { handled: false, reason: 'ads_cb_delegate_advanced' };
}
