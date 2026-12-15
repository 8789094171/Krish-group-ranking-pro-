/**
 * KRISH GROUP RANKING PRO — ADVANCED TELEGRAM ADS FEATURES
 *
 * Covers:
 * 1. Smart Ad Marketplace (/admarket, /browseads, /postad, /buyad, /sellad, /adrequests, /adcategories)
 * 2. Channel Directory Ad Metadata (/removechannel, /channelverify + /channels, /channelinfo, /channelstats helpers)
 * 3. Real Campaign Tracking (/trackcampaign, /campaignreport, /clickstats, /deliveryreport, /conversionstats) + HTTP redirect tracker
 * 4. Promotion Booking (/bookpromo, /mybookings, /bookingcalendar, /cancelbooking, /bookingstatus)
 * 5. Referral Rewards (/myreferrals, /referralleaderboard)
 * 6. Ad Design Studio (/adstudio, /adtemplates, /adbranding, /adimage) with real sharp PNG rendering
 * 7. Ad Quality & Safety (/adreview, /reportad, /blockadvertiser, /adpolicy, /appealad)
 * 8. Business Dashboard (/business, /businessprofile, /businessstats, /businessbilling, /businesshistory)
 * 9. Automatic Campaign Assistant (/adassistant, /suggestad, /rewritead, /campaignideas) via Gemini API
 */

import crypto from 'crypto';
import type { Express } from 'express';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { and, desc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { db } from '../db/index.ts';
import {
  channels,
  promoAdvertisements,
  promoBookings,
  promoBusinessProfiles,
  promoCampaigns,
  promoChannelProfiles,
  promoClickEvents,
  promoDeliveryLogs,
  promoMarketplaceListings,
  promoReportsAppeals,
  telegramStarsPayments,
  tgUserProfiles,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { requireAdmin } from '../middleware/auth.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { syncChannelStatus } from './broadcast.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import {
  buildAdTrackingUrl,
  ensurePromoAdsTables,
  getEffectivePromoSubscription,
  isAdsAdminOrOwner,
  isAdvertiserBlocked,
  sanitizeHttpsUrl,
  sendPromoNotification,
} from './telegram-ads-system.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  getVerifiedBotInfo,
  isPublicHttpsUrl,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';
import { sendPhotoWithTextFallback } from './visual-report-cards.ts';

export const PROMO_ADVANCED_COMMAND_NAMES = new Set<string>([
  // 1. Smart Ad Marketplace
  'admarket',
  'browseads',
  'postad',
  'buyad',
  'sellad',
  'adrequests',
  'adcategories',
  // 2. Channel Directory additions
  'removechannel',
  'channelverify',
  // 3. Campaign Tracking
  'trackcampaign',
  'campaignreport',
  'clickstats',
  'deliveryreport',
  'conversionstats',
  // 4. Promotion Booking
  'bookpromo',
  'mybookings',
  'bookingcalendar',
  'cancelbooking',
  'bookingstatus',
  // 5. Referral Rewards (preserves existing /referral in bot-ultimate-economy.ts)
  'myreferrals',
  'referralleaderboard',
  // 6. Ad Design Studio
  'adstudio',
  'adtemplates',
  'adbranding',
  'adimage',
  // 7. Ad Quality & Safety
  'adreview',
  'reportad',
  'blockadvertiser',
  'adpolicy',
  'appealad',
  // 8. Business Dashboard
  'business',
  'businessprofile',
  'businessstats',
  'businessbilling',
  'businesshistory',
  // 9. Automatic Campaign Assistant (Gemini AI)
  'adassistant',
  'suggestad',
  'rewritead',
  'campaignideas',
]);

const AD_CATEGORIES = [
  'General',
  'Technology',
  'Education',
  'Gaming',
  'Business',
  'Community',
  'Entertainment',
  'News',
  'E-Commerce',
  'Lifestyle',
] as const;

let cachedAiClient: GoogleGenAI | null = null;
let cachedAiKey = '';

function getAdsGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  if (!cachedAiClient || cachedAiKey !== apiKey) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedAiKey = apiKey;
  }
  return cachedAiClient;
}

async function generateHonestAdAssistantResponse(taskPrompt: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const ai = getAdsGeminiClient();
  if (!ai) {
    return {
      ok: false,
      error: 'Gemini AI API key is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: taskPrompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        systemInstruction:
          'You are an honest, compliant Telegram advertising copywriter and campaign planner for KRISH GROUP RANKING PRO. ' +
          'STRICT RULES: ' +
          '1. Never invent business metrics, customer counts, discounts, testimonials, or unverifiable claims. ' +
          '2. Never promise guaranteed followers, guaranteed sales, or guaranteed profits. ' +
          '3. Keep output clean, concise (under 220 words), well-formatted in plain text with subtle emojis, ready for Telegram. ' +
          '4. Only use facts provided by the user.',
      },
    });
    const text = (response.text || '').trim();
    if (!text) {
      return { ok: false, error: 'AI returned an empty response. Please try again with more details.' };
    }
    return { ok: true, text };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach Gemini AI service right now.',
    };
  }
}

function escapeXml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w.slice(0, maxChars);
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ` ${w}`;
    } else {
      lines.push(cur);
      cur = w.slice(0, maxChars);
      if (lines.length >= maxLines) break;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  return lines;
}

/**
 * Real sharp SVG->PNG Ad Studio banner renderer (1080x600)
 * Supports Luxury, Kawaii, Business, and Standard styles + custom brand color & watermark.
 */
export async function renderAdStudioCardPng(params: {
  title: string;
  bodyText: string;
  templateStyle: string;
  category: string;
  watermarkText: string;
  brandColor?: string;
  websiteLabel?: string | null;
}): Promise<Buffer> {
  const style = (params.templateStyle || 'standard').toLowerCase();
  const safeAccent = /^#[0-9a-fA-F]{6}$/.test(params.brandColor || '')
    ? params.brandColor!
    : style === 'luxury'
      ? '#F59E0B'
      : style === 'kawaii'
        ? '#EC4899'
        : style === 'business'
          ? '#38BDF8'
          : '#10B981';

  const bg1 =
    style === 'luxury'
      ? '#0F0D0A'
      : style === 'kawaii'
        ? '#2A1228'
        : style === 'business'
          ? '#0B1324'
          : '#0A1622';
  const bg2 =
    style === 'luxury'
      ? '#261B0C'
      : style === 'kawaii'
        ? '#4C1D42'
        : style === 'business'
          ? '#172542'
          : '#112A36';
  const badgeLabel =
    style === 'luxury'
      ? 'LUXURY SPONSORED FEATURE'
      : style === 'kawaii'
        ? 'KAWAII PROMO STUDIO'
        : style === 'business'
          ? 'BUSINESS ANNOUNCEMENT'
          : 'KRISH VERIFIED PROMOTION';

  const titleLines = wrapLines(params.title || 'Featured Promotion', 34, 2);
  const bodyLines = wrapLines(params.bodyText || '', 54, 4);
  const watermark = (params.watermarkText || 'KRISH PROMO').slice(0, 40);
  const category = (params.category || 'General').toUpperCase().slice(0, 24);
  const footerLink = params.websiteLabel ? params.websiteLabel.replace(/^https?:\/\//i, '').slice(0, 48) : 'Verified Telegram Promotion';

  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="72" y="${182 + idx * 54}" font-family="DejaVu Sans, Arial, sans-serif" font-size="42" font-weight="800" fill="#FFFFFF">${escapeXml(line)}</text>`
    )
    .join('');

  const bodyStartY = 182 + titleLines.length * 54 + 24;
  const bodySvg = bodyLines
    .map(
      (line, idx) =>
        `<text x="72" y="${bodyStartY + idx * 34}" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" font-weight="400" fill="#E2E8F0">${escapeXml(line)}</text>`
    )
    .join('');

  const svg = `
  <svg width="1080" height="600" viewBox="0 0 1080 600" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bg1}"/>
        <stop offset="100%" stop-color="${bg2}"/>
      </linearGradient>
      <linearGradient id="bar" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="${safeAccent}"/>
        <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.35"/>
      </linearGradient>
    </defs>
    <rect width="1080" height="600" fill="url(#bg)"/>
    <circle cx="960" cy="110" r="190" fill="${safeAccent}" fill-opacity="0.12"/>
    <circle cx="140" cy="540" r="150" fill="${safeAccent}" fill-opacity="0.08"/>
    <rect x="36" y="36" width="1008" height="528" rx="26" fill="none" stroke="${safeAccent}" stroke-opacity="0.45" stroke-width="2.5"/>
    <rect x="72" y="74" width="330" height="38" rx="19" fill="${safeAccent}" fill-opacity="0.22" stroke="${safeAccent}" stroke-width="1.2"/>
    <text x="92" y="99" font-family="DejaVu Sans, Arial, sans-serif" font-size="16" font-weight="700" fill="${safeAccent}" letter-spacing="1.2">${escapeXml(badgeLabel)}</text>
    <rect x="820" y="74" width="188" height="38" rx="19" fill="#FFFFFF" fill-opacity="0.08"/>
    <text x="914" y="99" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="15" font-weight="700" fill="#CBD5E1">${escapeXml(category)}</text>
    ${titleSvg}
    ${bodySvg}
    <rect x="72" y="476" width="936" height="2" fill="url(#bar)"/>
    <text x="72" y="522" font-family="DejaVu Sans, Arial, sans-serif" font-size="20" font-weight="700" fill="${safeAccent}">${escapeXml(footerLink)}</text>
    <text x="1008" y="522" text-anchor="end" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="700" fill="#94A3B8" letter-spacing="1.5">${escapeXml(watermark)}</text>
  </svg>`;

  return sharp(Buffer.from(svg)).png({ compressionLevel: 8 }).toBuffer();
}

async function resolveChannelRecord(query: string) {
  const clean = query.trim().replace(/^@/, '');
  if (!clean) return null;
  const rows = await db
    .select()
    .from(channels)
    .where(
      or(
        eq(channels.telegramChatId, query.trim()),
        ilike(channels.username, clean),
        /^\d+$/.test(clean) ? eq(channels.id, Number(clean)) : sql`false`
      )
    )
    .limit(1);
  return rows[0] || null;
}

// ============================================================
// ADVANCED COMMAND HANDLER
// ============================================================

export async function handlePromoAdvancedCommand(params: {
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
      reason: `ads_adv_${command}`,
      command,
      replyMessageId: res.ok ? res.messageId : undefined,
    };
  };

  // ==========================================================
  // 1. SMART AD MARKETPLACE
  // ==========================================================

  if (command === 'admarket') {
    const [counts] = await db
      .select({
        sellOpen: sql<number>`count(*) filter (where ${promoMarketplaceListings.status} = 'open' and ${promoMarketplaceListings.listingType} = 'sell_placement')::int`,
        buyOpen: sql<number>`count(*) filter (where ${promoMarketplaceListings.status} = 'open' and ${promoMarketplaceListings.listingType} = 'buy_request')::int`,
      })
      .from(promoMarketplaceListings);

    return sendHtml(
      `🛒 <b>SMART AD MARKETPLACE</b>\n\n` +
        `• Open Placement Offers: <b>${counts?.sellOpen ?? 0}</b>\n` +
        `• Open Advertiser Requests: <b>${counts?.buyOpen ?? 0}</b>\n\n` +
        `<b>Commands:</b>\n` +
        `• <code>/browseads [category|page]</code> — Browse marketplace listings\n` +
        `• <code>/postad Title | Category | PriceStars | Description</code> — Post a placement or ad offer\n` +
        `• <code>/sellad @channel | Category | PriceStars | Description</code> — Channel owners offer ad slots\n` +
        `• <code>/buyad &lt;listing_id&gt; | &lt;ad_id&gt; | [YYYY-MM-DD]</code> — Request placement on a listing\n` +
        `• <code>/adrequests</code> — View advertiser requests\n` +
        `• <code>/adcategories</code> — Browse categories`,
      {
        inline_keyboard: [
          [
            { text: '🔍 Browse Listings', callback_data: 'ads:market:1' },
            { text: '🏷️ Categories', callback_data: 'ads:cats' },
          ],
        ],
      }
    );
  }

  if (command === 'adcategories') {
    const counts = await db
      .select({
        category: promoMarketplaceListings.category,
        count: sql<number>`count(*)::int`,
      })
      .from(promoMarketplaceListings)
      .where(eq(promoMarketplaceListings.status, 'open'))
      .groupBy(promoMarketplaceListings.category);
    const map = new Map(counts.map((r) => [r.category.toLowerCase(), r.count]));
    const lines = [
      '🏷️ <b>AD MARKETPLACE CATEGORIES</b>',
      '',
      ...AD_CATEGORIES.map((c) => `• <b>${c}</b> — <code>${map.get(c.toLowerCase()) ?? 0}</code> open listing(s)`),
      '',
      'Filter with: <code>/browseads Technology</code>',
    ];
    return sendHtml(lines.join('\n'));
  }

  if (command === 'browseads' || command === 'adrequests') {
    const isRequests = command === 'adrequests';
    const firstArg = args[0] || '';
    const isNum = /^\d+$/.test(firstArg);
    const page = isNum ? Math.max(1, Number(firstArg)) : 1;
    const categoryFilter = !isNum && firstArg ? firstArg : null;
    const pageSize = 8;

    const conditions = [eq(promoMarketplaceListings.status, 'open')];
    if (isRequests) {
      conditions.push(eq(promoMarketplaceListings.listingType, 'buy_request'));
    }
    if (categoryFilter) {
      conditions.push(ilike(promoMarketplaceListings.category, categoryFilter));
    }

    const rows = await db
      .select()
      .from(promoMarketplaceListings)
      .where(and(...conditions))
      .orderBy(desc(promoMarketplaceListings.createdAt))
      .limit(pageSize + 1)
      .offset((page - 1) * pageSize);

    const hasNext = rows.length > pageSize;
    const slice = rows.slice(0, pageSize);

    if (slice.length === 0) {
      return sendHtml(
        isRequests
          ? '📋 <b>ADVERTISER REQUESTS</b>\n\nNo open advertiser requests yet. Post one with <code>/postad</code>.'
          : '🛒 <b>AD MARKETPLACE LISTINGS</b>\n\nNo open listings found. Channel owners can list slots with <code>/sellad</code>.'
      );
    }

    const lines = [
      isRequests
        ? `📋 <b>ADVERTISER REQUESTS (Page ${page})</b>`
        : `🛒 <b>AD MARKETPLACE LISTINGS (Page ${page})</b>`,
      '',
    ];
    for (const l of slice) {
      const badge = l.listingType === 'sell_placement' ? '📣 Placement' : '💼 Request';
      lines.push(
        `• <b>#${l.id}</b> [${badge} · ${escapeHtml(l.category)}] — <b>${escapeHtml(l.title)}</b>\n` +
          `  Price: <b>${l.priceStars > 0 ? `${l.priceStars} ⭐` : escapeHtml(l.priceLabel)}</b> · Audience: <b>${l.audienceCount.toLocaleString()}</b>\n` +
          `  ${escapeHtml(l.description.slice(0, 100))}`
      );
    }
    lines.push('', 'Book a listing: <code>/buyad &lt;listing_id&gt; | &lt;ad_id&gt; | [YYYY-MM-DD]</code>');

    const nav: Array<{ text: string; callback_data: string }> = [];
    if (page > 1) nav.push({ text: '⬅️ Prev', callback_data: `ads:market:${page - 1}` });
    if (hasNext) nav.push({ text: 'Next ➡️', callback_data: `ads:market:${page + 1}` });
    return sendHtml(lines.join('\n'), nav.length ? { inline_keyboard: [nav] } : undefined);
  }

  if (command === 'postad') {
    const blockCheck = await isAdvertiserBlocked(userId);
    if (blockCheck.blocked) {
      return sendHtml(`⛔ Your advertiser account is blocked: ${escapeHtml(blockCheck.reason || 'Policy violation')}`);
    }
    const p = rawArgsText.split('|').map((s) => s.trim());
    const title = p[0] || '';
    const category = (p[1] || 'General').slice(0, 40);
    const priceStars = Math.max(0, Math.round(Number(p[2]) || 0));
    const description = p[3] || '';
    const adId = p[4] ? Number(p[4]) : null;
    if (!title || !description) {
      return sendHtml(
        `⚠️ <b>Usage:</b>\n<code>/postad Campaign Title | Category | BudgetStars | Description | [AdID]</code>\nExample: <code>/postad SaaS Launch Promo | Technology | 250 | Looking for verified tech channels | 1</code>`
      );
    }

    const [created] = await db
      .insert(promoMarketplaceListings)
      .values({
        listingType: 'buy_request',
        ownerTelegramId: userId,
        ownerUsername: username,
        title: title.slice(0, 120),
        category,
        description: description.slice(0, 400),
        priceStars,
        priceLabel: priceStars > 0 ? `${priceStars} ⭐` : 'Negotiable',
        adId: adId && Number.isInteger(adId) ? adId : null,
        status: 'open',
      })
      .returning();

    return sendHtml(
      `✅ <b>ADVERTISER REQUEST POSTED (#${created.id})</b>\n\n` +
        `• Title: <b>${escapeHtml(created.title)}</b>\n` +
        `• Category: <b>${escapeHtml(created.category)}</b>\n` +
        `• Budget: <b>${created.priceStars > 0 ? `${created.priceStars} ⭐` : 'Negotiable'}</b>\n` +
        `Visible now in <code>/adrequests</code> and <code>/browseads</code>.`
    );
  }

  if (command === 'sellad') {
    const p = rawArgsText.split('|').map((s) => s.trim());
    const channelQuery = p[0] || '';
    const category = (p[1] || 'General').slice(0, 40);
    const priceStars = Math.max(0, Math.round(Number(p[2]) || 0));
    const description = p[3] || '';
    if (!channelQuery || !description) {
      return sendHtml(
        `⚠️ <b>Usage:</b>\n<code>/sellad @yourchannel | Category | PriceStars | Slot description</code>\n<i>You must be an authorized owner/admin of the registered channel.</i>`
      );
    }

    const ch = await resolveChannelRecord(channelQuery);
    if (!ch || !ch.isActive || !ch.isAuthorized) {
      return sendHtml('❌ Channel not found or not authorized. Register it first with <code>/addchannel @yourchannel</code>.');
    }

    const [chProf] = await db
      .select({ ownerTelegramId: promoChannelProfiles.ownerTelegramId })
      .from(promoChannelProfiles)
      .where(eq(promoChannelProfiles.channelId, ch.id))
      .limit(1);
    const tgAdmin = await isTelegramChatAdministrator(ch.telegramChatId, from.id).catch(() => ({ isAdmin: false }));
    const isChOwner = isAdmin || ch.ownerTelegramId === userId || chProf?.ownerTelegramId === userId || tgAdmin.isAdmin;
    if (!isChOwner) {
      return sendHtml('⛔ Only the verified channel owner/admin or bot admin can offer ad placements for this channel.');
    }

    const [created] = await db
      .insert(promoMarketplaceListings)
      .values({
        listingType: 'sell_placement',
        ownerTelegramId: userId,
        ownerUsername: username,
        channelChatId: ch.telegramChatId,
        title: `${ch.title} — Ad Placement`.slice(0, 120),
        category,
        description: description.slice(0, 400),
        audienceCount: ch.memberCount || 0,
        priceStars,
        priceLabel: priceStars > 0 ? `${priceStars} ⭐` : 'Contact Owner',
        status: 'open',
      })
      .returning();

    await db
      .insert(promoChannelProfiles)
      .values({
        channelId: ch.id,
        telegramChatId: ch.telegramChatId,
        ownerTelegramId: userId,
        category,
        slotPriceStars: priceStars,
        slotPriceLabel: priceStars > 0 ? `${priceStars} ⭐` : 'Contact Owner',
        acceptsPromos: true,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: promoChannelProfiles.channelId,
        set: {
          ownerTelegramId: userId,
          category,
          slotPriceStars: priceStars,
          slotPriceLabel: priceStars > 0 ? `${priceStars} ⭐` : 'Contact Owner',
          acceptsPromos: true,
          updatedAt: new Date(),
        },
      });

    return sendHtml(
      `✅ <b>PLACEMENT OFFER LISTED (#${created.id})</b>\n\n` +
        `• Channel: <b>${escapeHtml(ch.title)}</b> (${ch.memberCount.toLocaleString()} verified subscribers)\n` +
        `• Category: <b>${escapeHtml(category)}</b>\n` +
        `• Price: <b>${created.priceStars > 0 ? `${created.priceStars} ⭐` : 'Contact Owner'}</b>\n` +
        `Advertisers can now book slots via <code>/buyad ${created.id} | &lt;ad_id&gt;</code>.`
    );
  }

  if (command === 'buyad') {
    const p = rawArgsText.split('|').map((s) => s.trim());
    const listingId = Number(p[0]);
    const adId = p[1] ? Number(p[1]) : null;
    const slotDate = p[2] && /^\d{4}-\d{2}-\d{2}$/.test(p[2]) ? p[2] : new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    if (!Number.isInteger(listingId) || listingId <= 0) {
      return sendHtml('⚠️ Usage: <code>/buyad &lt;listing_id&gt; | &lt;ad_id&gt; | [YYYY-MM-DD]</code>');
    }

    const [listing] = await db
      .select()
      .from(promoMarketplaceListings)
      .where(and(eq(promoMarketplaceListings.id, listingId), eq(promoMarketplaceListings.status, 'open')))
      .limit(1);
    if (!listing) return sendHtml(`❌ Marketplace listing <code>#${listingId}</code> not found or closed.`);

    if (adId) {
      const [ad] = await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, adId)).limit(1);
      if (!ad || (!isAdmin && ad.advertiserTelegramId !== userId)) {
        return sendHtml(`❌ Advertisement <code>#${adId}</code> not found or not owned by you.`);
      }
    }

    const [booking] = await db
      .insert(promoBookings)
      .values({
        channelChatId: listing.channelChatId || `listing_${listing.id}`,
        channelTitle: listing.title,
        channelOwnerTelegramId: listing.ownerTelegramId,
        advertiserTelegramId: userId,
        advertiserUsername: username,
        adId: adId && Number.isInteger(adId) ? adId : null,
        slotDate,
        slotTime: '18:00',
        timezone: 'UTC',
        priceStars: listing.priceStars,
        notes: `Marketplace listing #${listing.id}`,
        status: 'pending_owner',
      })
      .returning();

    await sendPromoNotification({
      telegramUserId: listing.ownerTelegramId,
      kind: 'bookingUpdates',
      text:
        `📅 <b>NEW MARKETPLACE BOOKING REQUEST (#${booking.id})</b>\n\n` +
        `• Listing: <b>${escapeHtml(listing.title)}</b>\n` +
        `• Advertiser: <code>${escapeHtml(userId)}</code>${username ? ` (@${escapeHtml(username)})` : ''}\n` +
        `• Requested Slot: <code>${slotDate} 18:00 UTC</code>\n` +
        `• Price: <b>${booking.priceStars > 0 ? `${booking.priceStars} ⭐` : 'Negotiable'}</b>\n\n` +
        `Approve or reject via buttons or <code>/bookingstatus ${booking.id}</code>.`,
    });

    return sendHtml(
      `📅 <b>BOOKING REQUEST SUBMITTED (#${booking.id})</b>\n\n` +
        `• Listing: <b>${escapeHtml(listing.title)}</b>\n` +
        `• Requested Date: <code>${slotDate}</code>\n` +
        `• Status: <b>Pending Channel Owner Approval</b>\n` +
        `Track with <code>/bookingstatus ${booking.id}</code>.`,
      {
        inline_keyboard: [
          [
            { text: '✅ Owner Approve', callback_data: `ads:book:approve:${booking.id}` },
            { text: '❌ Owner Reject', callback_data: `ads:book:reject:${booking.id}` },
          ],
        ],
      }
    );
  }

  // ==========================================================
  // 2. CHANNEL DIRECTORY ADDITIONS (/removechannel, /channelverify)
  // ==========================================================

  if (command === 'removechannel') {
    const query = rawArgsText.trim();
    if (!query) return sendHtml('⚠️ Usage: <code>/removechannel &lt;@channel_or_chat_id&gt;</code>');
    const ch = await resolveChannelRecord(query);
    if (!ch) return sendHtml(`❌ Channel <code>${escapeHtml(query)}</code> not found.`);

    const [chProf] = await db
      .select({ ownerTelegramId: promoChannelProfiles.ownerTelegramId })
      .from(promoChannelProfiles)
      .where(eq(promoChannelProfiles.channelId, ch.id))
      .limit(1);
    const tgAdmin = await isTelegramChatAdministrator(ch.telegramChatId, from.id).catch(() => ({ isAdmin: false }));
    if (!isAdmin && ch.ownerTelegramId !== userId && chProf?.ownerTelegramId !== userId && !tgAdmin.isAdmin) {
      return sendHtml('⛔ Only the authorized channel owner or a bot administrator can remove this channel.');
    }

    await db
      .update(channels)
      .set({ isActive: false, isAuthorized: false, updatedAt: new Date() })
      .where(eq(channels.id, ch.id));
    await db
      .update(promoChannelProfiles)
      .set({ acceptsPromos: false, isVerifiedForAds: false, updatedAt: new Date() })
      .where(eq(promoChannelProfiles.channelId, ch.id));

    return sendHtml(`🗑️ Channel <b>${escapeHtml(ch.title)}</b> (<code>${escapeHtml(ch.telegramChatId)}</code>) has been removed from active ad placements.`);
  }

  if (command === 'channelverify') {
    const query = rawArgsText.trim();
    if (!query) return sendHtml('⚠️ Usage: <code>/channelverify &lt;@channel_or_chat_id&gt;</code>');
    const ch = await resolveChannelRecord(query);
    if (!ch) return sendHtml(`❌ Channel <code>${escapeHtml(query)}</code> not found. Register it first with <code>/addchannel</code>.`);

    const [chProf] = await db
      .select({ ownerTelegramId: promoChannelProfiles.ownerTelegramId })
      .from(promoChannelProfiles)
      .where(eq(promoChannelProfiles.channelId, ch.id))
      .limit(1);
    const tgAdmin = await isTelegramChatAdministrator(ch.telegramChatId, from.id).catch(() => ({ isAdmin: false }));
    if (!isAdmin && ch.ownerTelegramId !== userId && chProf?.ownerTelegramId !== userId && !tgAdmin.isAdmin) {
      return sendHtml('⛔ Channel-owner or bot-admin authorization is required to verify a channel.');
    }

    const syncRes = await syncChannelStatus(ch.id).catch(() => null);
    const live = syncRes && syncRes.ok ? syncRes.channel : ch;
    const verifiedNow = Boolean(live.isActive && live.isAuthorized && live.canPostMessages);

    await db
      .insert(promoChannelProfiles)
      .values({
        channelId: ch.id,
        telegramChatId: ch.telegramChatId,
        ownerTelegramId: ch.ownerTelegramId || userId,
        acceptsPromos: verifiedNow,
        isVerifiedForAds: verifiedNow,
        verifiedBy: userId,
        verifiedAt: verifiedNow ? new Date() : null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: promoChannelProfiles.channelId,
        set: {
          ownerTelegramId: ch.ownerTelegramId || userId,
          acceptsPromos: verifiedNow,
          isVerifiedForAds: verifiedNow,
          verifiedBy: userId,
          verifiedAt: verifiedNow ? new Date() : null,
          updatedAt: new Date(),
        },
      });

    return sendHtml(
      `🛡️ <b>CHANNEL AD VERIFICATION — ${escapeHtml(live.title)}</b>\n\n` +
        `• Chat ID: <code>${escapeHtml(live.telegramChatId)}</code>\n` +
        `• Live Subscribers: <b>${live.memberCount.toLocaleString()}</b>\n` +
        `• Bot Post Permission: <b>${live.canPostMessages ? '✅ Verified' : '❌ Missing'}</b>\n` +
        `• Ad Placement Status: <b>${verifiedNow ? '✅ VERIFIED &amp; AVAILABLE' : '⚠️ NOT ELIGIBLE'}</b>`
    );
  }

  // ==========================================================
  // 3. CAMPAIGN TRACKING
  // ==========================================================

  if (
    command === 'trackcampaign' ||
    command === 'campaignreport' ||
    command === 'clickstats' ||
    command === 'deliveryreport' ||
    command === 'conversionstats'
  ) {
    const id = Number(args[0]);
    if (!Number.isInteger(id) || id <= 0) {
      return sendHtml(`⚠️ Usage: <code>/${command} &lt;campaign_or_ad_id&gt;</code>`);
    }

    let [camp] = await db.select().from(promoCampaigns).where(eq(promoCampaigns.id, id)).limit(1);
    let [ad] = camp
      ? await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, camp.adId)).limit(1)
      : await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, id)).limit(1);

    if (!camp && !ad) {
      return sendHtml(`❌ No campaign or ad found with ID <code>#${id}</code>.`);
    }
    const ownerId = camp?.advertiserTelegramId ?? ad?.advertiserTelegramId ?? '';
    if (!isAdmin && ownerId !== userId) {
      return sendHtml('⛔ You can only view tracking reports for your own campaigns.');
    }

    const adId = ad?.id ?? camp?.adId ?? 0;
    const [logs, clickAgg] = await Promise.all([
      camp
        ? db
            .select()
            .from(promoDeliveryLogs)
            .where(eq(promoDeliveryLogs.campaignId, camp.id))
            .orderBy(desc(promoDeliveryLogs.createdAt))
            .limit(12)
        : db
            .select()
            .from(promoDeliveryLogs)
            .where(eq(promoDeliveryLogs.adId, adId))
            .orderBy(desc(promoDeliveryLogs.createdAt))
            .limit(12),
      db
        .select({
          clicks: sql<number>`count(*) filter (where ${promoClickEvents.eventType} = 'click')::int`,
          uniqueVisitors: sql<number>`count(distinct case when ${promoClickEvents.eventType} = 'click' then ${promoClickEvents.visitorHash} end)::int`,
          conversions: sql<number>`count(*) filter (where ${promoClickEvents.eventType} = 'conversion')::int`,
          convValue: sql<string>`coalesce(sum(case when ${promoClickEvents.eventType} = 'conversion' then ${promoClickEvents.conversionValue} else 0 end), 0)::text`,
        })
        .from(promoClickEvents)
        .where(eq(promoClickEvents.adId, adId)),
    ]);

    const sentLogs = logs.filter((l) => l.status === 'sent');
    const failedLogs = logs.filter((l) => l.status === 'failed');
    const clicks = clickAgg[0]?.clicks ?? 0;
    const uniqueClicks = clickAgg[0]?.uniqueVisitors ?? 0;
    const conversions = clickAgg[0]?.conversions ?? 0;
    const convValue = Number(clickAgg[0]?.convValue ?? 0);
    const trackingUrl = ad ? buildAdTrackingUrl(ad.trackingCode, ad.websiteUrl) : null;

    if (command === 'clickstats') {
      return sendHtml(
        `🖱️ <b>MEASURED CLICK STATS — Ad #${adId}</b>\n\n` +
          `• Tracking Code: <code>${escapeHtml(ad?.trackingCode || 'N/A')}</code>\n` +
          (trackingUrl ? `• Tracked Redirect URL: <code>${escapeHtml(trackingUrl)}</code>\n` : '') +
          `• Total Measured Clicks: <b>${clicks.toLocaleString()}</b>\n` +
          `• Unique Visitors: <b>${uniqueClicks.toLocaleString()}</b>\n` +
          `<i>Only genuine HTTP redirect clicks are counted. Zero fabricated statistics.</i>`
      );
    }

    if (command === 'conversionstats') {
      const rate = clicks > 0 ? ((conversions / clicks) * 100).toFixed(2) : '0.00';
      return sendHtml(
        `🎯 <b>VERIFIED CONVERSION STATS — Ad #${adId}</b>\n\n` +
          `• Verified Conversions: <b>${conversions.toLocaleString()}</b>\n` +
          `• Click-to-Conversion Rate: <b>${rate}%</b>\n` +
          `• Reported Conversion Value: <b>${convValue.toFixed(2)}</b>\n` +
          `• Webhook Endpoint: <code>POST /api/ads/conversion</code> (requires trackingCode)`
      );
    }

    if (command === 'deliveryreport') {
      const logLines =
        logs.length === 0
          ? ['<i>No delivery attempts logged yet.</i>']
          : logs.map(
              (l) =>
                `• ${l.status === 'sent' ? '✅' : '❌'} <b>${escapeHtml(l.destinationTitle)}</b> (${l.audienceSnapshot.toLocaleString()} audience)` +
                (l.errorMessage ? ` — <code>${escapeHtml(l.errorMessage.slice(0, 80))}</code>` : '')
            );
      return sendHtml(
        `📬 <b>DELIVERY REPORT — ${camp ? `Campaign #${camp.id}` : `Ad #${adId}`}</b>\n\n` +
          `• Delivered: <b>${camp ? camp.deliveredCount : sentLogs.length}</b> · Failed: <b>${camp ? camp.failedCount : failedLogs.length}</b>\n\n` +
          `<b>Recent Attempts:</b>\n${logLines.join('\n')}`
      );
    }

    // /trackcampaign & /campaignreport
    const durationHours =
      camp?.startAt
        ? Math.max(0, Math.round(((camp.endAt ? Math.min(Date.now(), camp.endAt.getTime()) : Date.now()) - camp.startAt.getTime()) / 3_600_000))
        : 0;
    return sendHtml(
      `📈 <b>CAMPAIGN PERFORMANCE REPORT — ${camp ? `#${camp.id}` : `Ad #${adId}`}</b>\n\n` +
        `• Title: <b>${escapeHtml(camp?.title || ad?.title || 'Campaign')}</b>\n` +
        `• Status: <b>${escapeHtml(camp?.status || ad?.status || 'active')}</b>\n` +
        `• Elapsed Duration: <b>${durationHours} hour(s)</b>\n\n` +
        `<b>Verified Metrics:</b>\n` +
        `• Messages Delivered: <b>${camp ? camp.deliveredCount : sentLogs.length}</b>\n` +
        `• Failed Deliveries: <b>${camp ? camp.failedCount : failedLogs.length}</b>\n` +
        `• Verified Reach: <b>${(camp?.verifiedReachTotal ?? 0).toLocaleString()}</b>\n` +
        `• Measured Clicks: <b>${clicks}</b> (<b>${uniqueClicks}</b> unique)\n` +
        `• Verified Conversions: <b>${conversions}</b>`
    );
  }

  // ==========================================================
  // 4. PROMOTION BOOKING
  // ==========================================================

  if (command === 'bookpromo') {
    const p = rawArgsText.split('|').map((s) => s.trim());
    const channelQuery = p[0] || '';
    const slotDate = p[1] || '';
    const slotTime = p[2] || '18:00';
    const adId = p[3] ? Number(p[3]) : null;
    const notes = p[4] || '';

    if (!channelQuery || !/^\d{4}-\d{2}-\d{2}$/.test(slotDate)) {
      return sendHtml(
        `📅 <b>BOOK A PROMOTION SLOT</b>\n\n` +
          `<b>Usage:</b>\n<code>/bookpromo @channel | YYYY-MM-DD | HH:MM | [AdID] | [Notes]</code>\n` +
          `Example: <code>/bookpromo @mychannel | 2026-12-20 | 18:00 | 1 | Evening pinned post</code>\n\n` +
          `<i>All bookings require channel-owner approval before confirmation.</i>`
      );
    }

    const ch = await resolveChannelRecord(channelQuery);
    if (!ch || !ch.isActive || !ch.isAuthorized) {
      return sendHtml('❌ Channel not found or not available for bookings. Browse verified channels with <code>/channels</code>.');
    }

    const [profile] = await db
      .select()
      .from(promoChannelProfiles)
      .where(eq(promoChannelProfiles.channelId, ch.id))
      .limit(1);

    if (profile && !profile.acceptsPromos) {
      return sendHtml('⛔ This channel is currently not accepting promotion bookings.');
    }

    // Check slot conflict for already-approved bookings
    const [conflict] = await db
      .select({ id: promoBookings.id })
      .from(promoBookings)
      .where(
        and(
          eq(promoBookings.channelChatId, ch.telegramChatId),
          eq(promoBookings.slotDate, slotDate),
          eq(promoBookings.slotTime, slotTime),
          eq(promoBookings.status, 'approved')
        )
      )
      .limit(1);
    if (conflict) {
      return sendHtml(`⚠️ Slot <code>${slotDate} ${slotTime}</code> is already booked in <b>${escapeHtml(ch.title)}</b>. Check <code>/bookingcalendar ${escapeHtml(channelQuery)}</code>.`);
    }

    const ownerTgId = profile?.ownerTelegramId || ch.ownerTelegramId || null;
    const [created] = await db
      .insert(promoBookings)
      .values({
        channelChatId: ch.telegramChatId,
        channelTitle: ch.title,
        channelOwnerTelegramId: ownerTgId,
        advertiserTelegramId: userId,
        advertiserUsername: username,
        adId: adId && Number.isInteger(adId) ? adId : null,
        slotDate,
        slotTime: slotTime.slice(0, 10),
        timezone: 'UTC',
        priceStars: profile?.slotPriceStars ?? 0,
        notes: notes.slice(0, 250),
        status: 'pending_owner',
      })
      .returning();

    if (ownerTgId) {
      await sendPromoNotification({
        telegramUserId: ownerTgId,
        kind: 'bookingUpdates',
        text:
          `📅 <b>PROMOTION SLOT REQUEST (#${created.id})</b>\n\n` +
          `• Channel: <b>${escapeHtml(ch.title)}</b>\n` +
          `• Slot: <code>${slotDate} ${slotTime} UTC</code>\n` +
          `• Advertiser: <code>${escapeHtml(userId)}</code>\n` +
          `• Notes: ${escapeHtml(notes || 'None')}\n\n` +
          `Approve or reject via <code>/bookingstatus ${created.id}</code>.`,
      });
    }

    return sendHtml(
      `📅 <b>PROMOTION SLOT REQUESTED (#${created.id})</b>\n\n` +
        `• Channel: <b>${escapeHtml(ch.title)}</b>\n` +
        `• Slot: <code>${slotDate} ${slotTime} UTC</code>\n` +
        `• Price: <b>${created.priceStars > 0 ? `${created.priceStars} ⭐` : 'Set by Channel Owner'}</b>\n` +
        `• Status: <b>Pending Channel-Owner Approval</b>`,
      {
        inline_keyboard: [
          [
            { text: '✅ Owner Approve', callback_data: `ads:book:approve:${created.id}` },
            { text: '❌ Owner Reject', callback_data: `ads:book:reject:${created.id}` },
          ],
        ],
      }
    );
  }

  if (command === 'mybookings') {
    const rows = await db
      .select()
      .from(promoBookings)
      .where(or(eq(promoBookings.advertiserTelegramId, userId), eq(promoBookings.channelOwnerTelegramId, userId)))
      .orderBy(desc(promoBookings.createdAt))
      .limit(12);

    if (rows.length === 0) {
      return sendHtml('📅 <b>MY BOOKINGS</b>\n\nNo bookings yet. Request a slot with <code>/bookpromo</code>.');
    }

    const lines = [`📅 <b>MY PROMOTION BOOKINGS (${rows.length})</b>`, ''];
    for (const b of rows) {
      const role = b.advertiserTelegramId === userId ? 'Advertiser' : 'Channel Owner';
      lines.push(
        `• <b>#${b.id}</b> [${escapeHtml(b.status)} · ${role}] — <b>${escapeHtml(b.channelTitle)}</b>\n` +
          `  Slot: <code>${escapeHtml(b.slotDate)} ${escapeHtml(b.slotTime)} ${escapeHtml(b.timezone)}</code> · Pay: <b>${escapeHtml(b.paymentStatus)}</b>`
      );
    }
    return sendHtml(lines.join('\n'));
  }

  if (command === 'bookingcalendar') {
    const channelQuery = rawArgsText.trim();
    const ch = channelQuery ? await resolveChannelRecord(channelQuery) : null;
    const rows = await db
      .select()
      .from(promoBookings)
      .where(
        ch
          ? and(eq(promoBookings.channelChatId, ch.telegramChatId), ne(promoBookings.status, 'cancelled'))
          : ne(promoBookings.status, 'cancelled')
      )
      .orderBy(promoBookings.slotDate, promoBookings.slotTime)
      .limit(15);

    if (rows.length === 0) {
      return sendHtml('🗓️ <b>BOOKING CALENDAR</b>\n\nAll upcoming promotion slots are currently open!');
    }

    const lines = [`🗓️ <b>BOOKING CALENDAR${ch ? ` — ${escapeHtml(ch.title)}` : ''}</b>`, ''];
    for (const b of rows) {
      lines.push(
        `• <code>${escapeHtml(b.slotDate)} ${escapeHtml(b.slotTime)}</code> — <b>${escapeHtml(b.channelTitle)}</b> [${escapeHtml(b.status)}]`
      );
    }
    return sendHtml(lines.join('\n'));
  }

  if (command === 'cancelbooking') {
    const bookingId = Number(args[0]);
    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      return sendHtml('⚠️ Usage: <code>/cancelbooking &lt;booking_id&gt;</code>');
    }
    const [b] = await db.select().from(promoBookings).where(eq(promoBookings.id, bookingId)).limit(1);
    if (!b || (!isAdmin && b.advertiserTelegramId !== userId && b.channelOwnerTelegramId !== userId)) {
      return sendHtml(`❌ Booking <code>#${bookingId}</code> not found or access denied.`);
    }
    await db
      .update(promoBookings)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(eq(promoBookings.id, b.id));
    return sendHtml(`🚫 Booking <code>#${b.id}</code> for <b>${escapeHtml(b.channelTitle)}</b> (${escapeHtml(b.slotDate)}) has been cancelled.`);
  }

  if (command === 'bookingstatus') {
    const bookingId = Number(args[0]);
    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      return sendHtml('⚠️ Usage: <code>/bookingstatus &lt;booking_id&gt;</code>');
    }
    const [b] = await db.select().from(promoBookings).where(eq(promoBookings.id, bookingId)).limit(1);
    if (!b || (!isAdmin && b.advertiserTelegramId !== userId && b.channelOwnerTelegramId !== userId)) {
      return sendHtml(`❌ Booking <code>#${bookingId}</code> not found.`);
    }

    const canApprove = isAdmin || b.channelOwnerTelegramId === userId;
    return sendHtml(
      `📅 <b>BOOKING STATUS — #${b.id}</b>\n\n` +
        `• Channel: <b>${escapeHtml(b.channelTitle)}</b>\n` +
        `• Slot: <code>${escapeHtml(b.slotDate)} ${escapeHtml(b.slotTime)} ${escapeHtml(b.timezone)}</code>\n` +
        `• Status: <b>${escapeHtml(b.status)}</b>\n` +
        `• Payment: <b>${escapeHtml(b.paymentStatus)}</b>${b.priceStars > 0 ? ` (${b.priceStars} ⭐)` : ''}\n` +
        `• Linked Ad: ${b.adId ? `<code>#${b.adId}</code>` : '<i>Not attached</i>'}` +
        (b.ownerResponseNote ? `\n• Owner Note: ${escapeHtml(b.ownerResponseNote)}` : ''),
      canApprove && b.status === 'pending_owner'
        ? {
            inline_keyboard: [
              [
                { text: '✅ Approve Booking', callback_data: `ads:book:approve:${b.id}` },
                { text: '❌ Reject Booking', callback_data: `ads:book:reject:${b.id}` },
              ],
            ],
          }
        : undefined
    );
  }

  // ==========================================================
  // 5. REFERRAL REWARDS (/myreferrals, /referralleaderboard)
  // ==========================================================

  if (command === 'myreferrals') {
    const [prof] = await db
      .select()
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, userId))
      .limit(1);
    const botInfo = await getVerifiedBotInfo().catch(() => null);
    const botUser = botInfo?.username || 'cchatfightbot';
    const refLink = `https://t.me/${botUser}?start=ref_${userId}`;

    const referred = await db
      .select({
        firstName: tgUserProfiles.firstName,
        username: tgUserProfiles.username,
        createdAt: tgUserProfiles.createdAt,
      })
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.referredByTelegramId, userId))
      .orderBy(desc(tgUserProfiles.createdAt))
      .limit(10);

    const refLines =
      referred.length === 0
        ? ['<i>No verified referrals yet. Share your link to earn real rewards!</i>']
        : referred.map(
            (r, i) =>
              `${i + 1}. <b>${escapeHtml(r.firstName)}</b>${r.username ? ` (@${escapeHtml(r.username)})` : ''} — ${r.createdAt.toISOString().slice(0, 10)}`
          );

    return sendHtml(
      `🎁 <b>MY VERIFIED REFERRALS</b>\n\n` +
        `• Personal Link: <code>${refLink}</code>\n` +
        `• Verified Referrals: <b>${prof?.referralCount ?? referred.length}</b>\n` +
        `• Anti-Fraud Guard: Duplicate &amp; self-referrals are automatically blocked.\n\n` +
        `<b>Recent Eligible Referrals:</b>\n${refLines.join('\n')}`
    );
  }

  if (command === 'referralleaderboard') {
    const leaders = await db
      .select({
        firstName: tgUserProfiles.firstName,
        username: tgUserProfiles.username,
        referralCount: tgUserProfiles.referralCount,
      })
      .from(tgUserProfiles)
      .where(sql`${tgUserProfiles.referralCount} > 0`)
      .orderBy(desc(tgUserProfiles.referralCount), desc(tgUserProfiles.xp))
      .limit(15);

    if (leaders.length === 0) {
      return sendHtml('🏆 <b>REFERRAL LEADERBOARD</b>\n\nNo verified referrals recorded yet. Get your link with <code>/referral</code>.');
    }

    const lines = ['🏆 <b>VERIFIED REFERRAL LEADERBOARD</b>', ''];
    leaders.forEach((l, i) => {
      const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `<b>#${i + 1}</b>`;
      lines.push(`${medal} <b>${escapeHtml(l.firstName)}</b> — <b>${l.referralCount}</b> genuine referral(s)`);
    });
    return sendHtml(lines.join('\n'));
  }

  // ==========================================================
  // 6. AD DESIGN STUDIO
  // ==========================================================

  if (command === 'adstudio') {
    return sendHtml(
      `🎨 <b>KRISH AD DESIGN STUDIO</b>\n\n` +
        `Create polished Telegram promotional banners and styled templates:\n` +
        `• <code>/adtemplates</code> — Preview Luxury, Kawaii, Business &amp; Standard templates\n` +
        `• <code>/adbranding BrandName | Watermark | #HexColor | [Website]</code> — Set your custom branding\n` +
        `• <code>/adimage &lt;ad_id&gt; [luxury|kawaii|business|standard]</code> — Render &amp; send real PNG banner via Telegram sendPhoto\n` +
        `• <code>/adpreview &lt;ad_id&gt;</code> — Preview formatted Telegram ad before publishing`,
      {
        inline_keyboard: [[{ text: '🎭 View Templates', callback_data: 'ads:templates' }]],
      }
    );
  }

  if (command === 'adtemplates') {
    return sendHtml(
      `🎭 <b>AD STUDIO MESSAGE TEMPLATES</b>\n\n` +
        `1. 👑 <b>luxury</b> — Framed gold sponsor header with clean divider\n` +
        `2. 🌸 <b>kawaii</b> — Soft sparkling aesthetic layout\n` +
        `3. 💼 <b>business</b> — Crisp corporate announcement layout\n` +
        `4. 📢 <b>standard</b> — Classic verified KRISH promotion card\n\n` +
        `Apply to any ad: <code>/editad &lt;ad_id&gt; | template | luxury</code>\n` +
        `Render PNG banner: <code>/adimage &lt;ad_id&gt; luxury</code>`
    );
  }

  if (command === 'adbranding') {
    const p = rawArgsText.split('|').map((s) => s.trim());
    if (p.length < 2 || !p[0]) {
      const [existing] = await db
        .select()
        .from(promoBusinessProfiles)
        .where(eq(promoBusinessProfiles.telegramUserId, userId))
        .limit(1);
      return sendHtml(
        `🏷️ <b>AD BRANDING &amp; WATERMARK</b>\n\n` +
          `• Business Name: <b>${escapeHtml(existing?.businessName || 'Not set')}</b>\n` +
          `• Watermark: <code>${escapeHtml(existing?.watermarkText || 'KRISH PROMO')}</code>\n` +
          `• Brand Color: <code>${escapeHtml(existing?.brandColor || '#D97706')}</code>\n\n` +
          `Update: <code>/adbranding Brand Name | Watermark Text | #F59E0B | https://yoursite.com</code>`
      );
    }

    const businessName = p[0].slice(0, 80);
    const watermarkText = (p[1] || businessName).slice(0, 50);
    const brandColor = p[2] && /^#[0-9a-fA-F]{6}$/.test(p[2]) ? p[2] : '#D97706';
    const websiteUrl = sanitizeHttpsUrl(p[3]);

    await db
      .insert(promoBusinessProfiles)
      .values({
        telegramUserId: userId,
        businessName,
        watermarkText,
        brandColor,
        websiteUrl,
        contactHandle: username ? `@${username}` : null,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: promoBusinessProfiles.telegramUserId,
        set: {
          businessName,
          watermarkText,
          brandColor,
          websiteUrl,
          updatedAt: new Date(),
        },
      });

    return sendHtml(
      `✅ <b>AD BRANDING SAVED</b>\n\n` +
        `• Brand: <b>${escapeHtml(businessName)}</b>\n` +
        `• Watermark: <code>${escapeHtml(watermarkText)}</code>\n` +
        `• Accent Color: <code>${escapeHtml(brandColor)}</code>\n` +
        `Now run <code>/adimage &lt;ad_id&gt;</code> to generate a branded PNG promotional card!`
    );
  }

  if (command === 'adimage') {
    const adId = Number(args[0]);
    const styleOverride = (args[1] || '').toLowerCase();
    if (!Number.isInteger(adId) || adId <= 0) {
      return sendHtml('⚠️ Usage: <code>/adimage &lt;ad_id&gt; [luxury|kawaii|business|standard]</code>');
    }
    const [ad] = await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, adId)).limit(1);
    if (!ad || (!isAdmin && ad.advertiserTelegramId !== userId)) {
      return sendHtml(`❌ Advertisement <code>#${adId}</code> not found.`);
    }

    const [brand] = await db
      .select()
      .from(promoBusinessProfiles)
      .where(eq(promoBusinessProfiles.telegramUserId, ad.advertiserTelegramId))
      .limit(1);

    const style = ['luxury', 'kawaii', 'business', 'standard'].includes(styleOverride)
      ? styleOverride
      : ad.templateStyle;

    const png = await renderAdStudioCardPng({
      title: ad.title,
      bodyText: ad.bodyText,
      templateStyle: style,
      category: ad.category,
      watermarkText: ad.watermarkText || brand?.watermarkText || brand?.businessName || 'KRISH PROMO',
      brandColor: brand?.brandColor,
      websiteLabel: ad.websiteUrl || ad.telegramLink || brand?.websiteUrl || null,
    });

    const sent = await sendPhotoWithTextFallback({
      chatId,
      replyToMessageId: replyTo,
      renderPng: async () => png,
      filename: `krish_ad_${ad.id}_${style}.png`,
      caption:
        `🎨 <b>AD STUDIO RENDER — #${ad.id} (${escapeHtml(style.toUpperCase())})</b>\n` +
        `<b>${escapeHtml(ad.title)}</b>\n` +
        `<i>Watermark: ${escapeHtml(ad.watermarkText || brand?.watermarkText || 'KRISH PROMO')}</i>`,
      fallbackText:
        `🎨 <b>AD STUDIO PREVIEW — #${ad.id}</b>\n<b>${escapeHtml(ad.title)}</b>\n\n${escapeHtml(ad.bodyText)}`,
    });
    return {
      handled: true,
      failed: !sent.ok,
      reason: 'ads_adimage_rendered',
      command,
      replyMessageId: sent.messageId,
    };
  }

  // ==========================================================
  // 7. AD QUALITY & SAFETY
  // ==========================================================

  if (command === 'adpolicy') {
    return sendHtml(
      `🛡️ <b>KRISH ADVERTISING QUALITY &amp; SAFETY POLICY</b>\n\n` +
        `1. <b>No Scams or Misleading Claims:</b> Guaranteed profits, fake giveaways, phishing, and credential harvesting are strictly prohibited.\n` +
        `2. <b>No Impersonation:</b> Ads must not impersonate Telegram, official institutions, or third-party brands.\n` +
        `3. <b>No Fake Growth or Spam:</b> Selling fake members/bots or unsolicited bulk messaging is prohibited.\n` +
        `4. <b>Authorized Delivery Only:</b> Promotions are sent exclusively to opted-in, owner-authorized channels and groups.\n` +
        `5. <b>Review &amp; Appeals:</b> Report suspicious ads with <code>/reportad &lt;ad_id&gt; &lt;reason&gt;</code> or appeal decisions with <code>/appealad &lt;ad_id&gt; | &lt;reason&gt;</code>.`
    );
  }

  if (command === 'reportad') {
    const adId = Number(args[0]);
    const reason = args.slice(1).join(' ').trim();
    if (!Number.isInteger(adId) || adId <= 0 || !reason) {
      return sendHtml('⚠️ Usage: <code>/reportad &lt;ad_id&gt; &lt;reason&gt;</code>');
    }
    const [ad] = await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, adId)).limit(1);
    if (!ad) return sendHtml(`❌ Advertisement <code>#${adId}</code> not found.`);

    const [created] = await db
      .insert(promoReportsAppeals)
      .values({
        recordType: 'report',
        adId: ad.id,
        targetTelegramUserId: ad.advertiserTelegramId,
        reporterTelegramUserId: userId,
        reason: reason.slice(0, 300),
        status: 'open',
      })
      .returning();

    return sendHtml(
      `🚨 <b>AD REPORT SUBMITTED (#${created.id})</b>\n\n` +
        `• Reported Ad: <code>#${ad.id}</code>\n` +
        `• Reason: ${escapeHtml(reason)}\n` +
        `An authorized administrator will review this report via <code>/adreview</code>.`
    );
  }

  if (command === 'appealad') {
    const p = rawArgsText.split('|').map((s) => s.trim());
    const adId = Number(p[0] || args[0]);
    const reason = p.slice(1).join(' | ').trim() || args.slice(1).join(' ').trim();
    if (!Number.isInteger(adId) || adId <= 0 || !reason) {
      return sendHtml('⚠️ Usage: <code>/appealad &lt;ad_id&gt; | &lt;explanation&gt;</code>');
    }
    const [ad] = await db.select().from(promoAdvertisements).where(eq(promoAdvertisements.id, adId)).limit(1);
    if (!ad || (!isAdmin && ad.advertiserTelegramId !== userId)) {
      return sendHtml(`❌ Advertisement <code>#${adId}</code> not found or not owned by you.`);
    }

    const [created] = await db
      .insert(promoReportsAppeals)
      .values({
        recordType: 'appeal',
        adId: ad.id,
        targetTelegramUserId: userId,
        reporterTelegramUserId: userId,
        reason: reason.slice(0, 400),
        status: 'open',
      })
      .returning();

    return sendHtml(
      `📩 <b>APPEAL SUBMITTED (#${created.id})</b>\n\n` +
        `• Ad: <code>#${ad.id}</code>\n` +
        `• Status: <b>Queued for Admin Review</b>`
    );
  }

  if (command === 'adreview') {
    if (!isAdmin) return sendHtml('⛔ Admin authorization required for <code>/adreview</code>.');

    // Support resolving a report/appeal: /adreview resolve <id> <upheld|overturned> [notes]
    if (args[0]?.toLowerCase() === 'resolve') {
      const recId = Number(args[1]);
      const decision = (args[2] || '').toLowerCase();
      const notes = args.slice(3).join(' ').trim();
      if (!Number.isInteger(recId) || !['upheld', 'overturned', 'resolved'].includes(decision)) {
        return sendHtml('⚠️ Usage: <code>/adreview resolve &lt;record_id&gt; &lt;upheld|overturned|resolved&gt; [notes]</code>');
      }
      const [rec] = await db
        .update(promoReportsAppeals)
        .set({
          status: decision,
          reviewedBy: userId,
          reviewNotes: notes || decision,
          reviewedAt: new Date(),
        })
        .where(eq(promoReportsAppeals.id, recId))
        .returning();
      if (!rec) return sendHtml(`❌ Review record <code>#${recId}</code> not found.`);

      if (rec.recordType === 'appeal' && decision === 'overturned' && rec.adId) {
        await db
          .update(promoAdvertisements)
          .set({ status: 'approved', rejectionReason: null, reviewedBy: userId, reviewedAt: new Date(), updatedAt: new Date() })
          .where(eq(promoAdvertisements.id, rec.adId));
      }
      return sendHtml(`✅ Review record <code>#${rec.id}</code> marked <b>${escapeHtml(decision)}</b>.`);
    }

    const openItems = await db
      .select()
      .from(promoReportsAppeals)
      .where(eq(promoReportsAppeals.status, 'open'))
      .orderBy(promoReportsAppeals.createdAt)
      .limit(12);

    if (openItems.length === 0) {
      return sendHtml('✅ <b>AD SAFETY REVIEW QUEUE</b>\n\nNo open reports or appeals.');
    }

    const lines = [`🛡️ <b>AD SAFETY REVIEW QUEUE (${openItems.length})</b>`, ''];
    for (const r of openItems) {
      lines.push(
        `• <b>#${r.id}</b> [${escapeHtml(r.recordType.toUpperCase())}] Ad <code>#${r.adId ?? 'N/A'}</code>\n` +
          `  Reason: ${escapeHtml(r.reason.slice(0, 120))}`
      );
    }
    lines.push('', 'Resolve: <code>/adreview resolve &lt;id&gt; &lt;upheld|overturned&gt; [notes]</code>');
    return sendHtml(lines.join('\n'));
  }

  if (command === 'blockadvertiser') {
    if (!isAdmin) return sendHtml('⛔ Admin authorization required for <code>/blockadvertiser</code>.');
    const targetId = (args[0] || '').trim();
    const reason = args.slice(1).join(' ').trim() || 'Violated advertising quality and safety policy.';
    if (!/^\d{4,20}$/.test(targetId)) {
      return sendHtml('⚠️ Usage: <code>/blockadvertiser &lt;telegram_user_id&gt; [reason]</code>');
    }
    const now = new Date();
    await db
      .insert(promoBusinessProfiles)
      .values({
        telegramUserId: targetId,
        isBlocked: true,
        blockReason: reason.slice(0, 300),
        blockedBy: userId,
        blockedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: promoBusinessProfiles.telegramUserId,
        set: {
          isBlocked: true,
          blockReason: reason.slice(0, 300),
          blockedBy: userId,
          blockedAt: now,
          updatedAt: now,
        },
      });

    await db
      .update(promoCampaigns)
      .set({ status: 'cancelled', rejectionReason: `Advertiser blocked: ${reason}`, updatedAt: now })
      .where(and(eq(promoCampaigns.advertiserTelegramId, targetId), eq(promoCampaigns.status, 'active')));

    await writeAuditLog({
      action: 'promo_advertiser_blocked',
      targetType: 'telegram_user',
      targetId,
      status: 'success',
      details: { blockedBy: userId, reason },
    }).catch(() => {});

    return sendHtml(`🚫 Advertiser <code>${escapeHtml(targetId)}</code> has been blocked and active campaigns cancelled.\nReason: ${escapeHtml(reason)}`);
  }

  // ==========================================================
  // 8. BUSINESS DASHBOARD
  // ==========================================================

  if (command === 'business') {
    const [sub, campAgg, bookAgg, payAgg] = await Promise.all([
      getEffectivePromoSubscription(userId),
      db
        .select({
          total: sql<number>`count(*)::int`,
          active: sql<number>`count(*) filter (where ${promoCampaigns.status} = 'active')::int`,
          delivered: sql<number>`coalesce(sum(${promoCampaigns.deliveredCount}), 0)::int`,
          reach: sql<number>`coalesce(sum(${promoCampaigns.verifiedReachTotal}), 0)::int`,
        })
        .from(promoCampaigns)
        .where(eq(promoCampaigns.advertiserTelegramId, userId)),
      db
        .select({
          total: sql<number>`count(*)::int`,
          approved: sql<number>`count(*) filter (where ${promoBookings.status} = 'approved')::int`,
        })
        .from(promoBookings)
        .where(eq(promoBookings.advertiserTelegramId, userId)),
      db
        .select({
          stars: sql<number>`coalesce(sum(case when ${telegramStarsPayments.status} = 'paid' and ${telegramStarsPayments.invoicePayload} like 'krish_ads_%' then ${telegramStarsPayments.starsAmount} else 0 end), 0)::int`,
        })
        .from(telegramStarsPayments)
        .where(eq(telegramStarsPayments.telegramUserId, userId)),
    ]);

    return sendHtml(
      `💼 <b>KRISH BUSINESS DASHBOARD</b>\n\n` +
        `• Promotion Plan: <b>${sub.planTier.toUpperCase()}</b> (${sub.status})\n` +
        `• Campaigns: <b>${campAgg[0]?.total ?? 0}</b> total · <b>${campAgg[0]?.active ?? 0}</b> active\n` +
        `• Verified Deliveries: <b>${campAgg[0]?.delivered ?? 0}</b> · Verified Reach: <b>${(campAgg[0]?.reach ?? 0).toLocaleString()}</b>\n` +
        `• Slot Bookings: <b>${bookAgg[0]?.total ?? 0}</b> total · <b>${bookAgg[0]?.approved ?? 0}</b> approved\n` +
        `• Confirmed Stars Spend: <b>${(payAgg[0]?.stars ?? 0).toLocaleString()} ⭐</b>\n\n` +
        `<b>Business Commands:</b>\n` +
        `• <code>/businessprofile</code> · <code>/businessstats</code> · <code>/businessbilling</code> · <code>/businesshistory</code>`
    );
  }

  if (command === 'businessprofile') {
    const p = rawArgsText.split('|').map((s) => s.trim());
    if (p.length >= 2 && p[0]) {
      const businessName = p[0].slice(0, 80);
      const tagline = (p[1] || '').slice(0, 140);
      const websiteUrl = sanitizeHttpsUrl(p[2]);
      await db
        .insert(promoBusinessProfiles)
        .values({
          telegramUserId: userId,
          businessName,
          tagline,
          websiteUrl,
          contactHandle: username ? `@${username}` : null,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: promoBusinessProfiles.telegramUserId,
          set: { businessName, tagline, websiteUrl, updatedAt: new Date() },
        });
    }

    const [prof] = await db
      .select()
      .from(promoBusinessProfiles)
      .where(eq(promoBusinessProfiles.telegramUserId, userId))
      .limit(1);

    return sendHtml(
      `🏢 <b>BUSINESS PROFILE</b>\n\n` +
        `• Business Name: <b>${escapeHtml(prof?.businessName || 'Not configured')}</b>\n` +
        `• Tagline: ${escapeHtml(prof?.tagline || 'Not set')}\n` +
        `• Website: ${prof?.websiteUrl ? escapeHtml(prof.websiteUrl) : '<i>Not set</i>'}\n` +
        `• Watermark: <code>${escapeHtml(prof?.watermarkText || 'KRISH PROMO')}</code>\n` +
        `• Account Standing: <b>${prof?.isBlocked ? '🚫 Restricted' : '✅ Good Standing'}</b>\n\n` +
        `Update: <code>/businessprofile Name | Tagline | https://website.com</code>`
    );
  }

  if (command === 'businessstats') {
    const [adAgg, campAgg] = await Promise.all([
      db
        .select({
          totalAds: sql<number>`count(*)::int`,
          clicks: sql<number>`coalesce(sum(${promoAdvertisements.clickCount}), 0)::int`,
          conversions: sql<number>`coalesce(sum(${promoAdvertisements.conversionCount}), 0)::int`,
        })
        .from(promoAdvertisements)
        .where(eq(promoAdvertisements.advertiserTelegramId, userId)),
      db
        .select({
          sent: sql<number>`coalesce(sum(${promoCampaigns.deliveredCount}), 0)::int`,
          failed: sql<number>`coalesce(sum(${promoCampaigns.failedCount}), 0)::int`,
          reach: sql<number>`coalesce(sum(${promoCampaigns.verifiedReachTotal}), 0)::int`,
        })
        .from(promoCampaigns)
        .where(eq(promoCampaigns.advertiserTelegramId, userId)),
    ]);

    return sendHtml(
      `📊 <b>BUSINESS PERFORMANCE STATS</b>\n\n` +
        `• Total Ads Created: <b>${adAgg[0]?.totalAds ?? 0}</b>\n` +
        `• Verified Posts Delivered: <b>${campAgg[0]?.sent ?? 0}</b> (Failed: <b>${campAgg[0]?.failed ?? 0}</b>)\n` +
        `• Cumulative Verified Reach: <b>${(campAgg[0]?.reach ?? 0).toLocaleString()}</b>\n` +
        `• Measured Link Clicks: <b>${(adAgg[0]?.clicks ?? 0).toLocaleString()}</b>\n` +
        `• Verified Conversions: <b>${(adAgg[0]?.conversions ?? 0).toLocaleString()}</b>`
    );
  }

  if (command === 'businessbilling') {
    const payments = await db
      .select()
      .from(telegramStarsPayments)
      .where(
        and(
          eq(telegramStarsPayments.telegramUserId, userId),
          sql`${telegramStarsPayments.invoicePayload} like 'krish_ads_%'`
        )
      )
      .orderBy(desc(telegramStarsPayments.createdAt))
      .limit(12);

    if (payments.length === 0) {
      return sendHtml('💳 <b>BUSINESS BILLING</b>\n\nNo Telegram Stars promotion invoices recorded yet.');
    }

    const lines = ['💳 <b>BUSINESS BILLING &amp; RECEIPTS</b>', ''];
    for (const p of payments) {
      lines.push(
        `• <b>#${p.id}</b> — <b>${escapeHtml(p.title)}</b> · <b>${p.starsAmount} ⭐</b> [${escapeHtml(p.status.toUpperCase())}] (${p.createdAt.toISOString().slice(0, 10)})`
      );
    }
    return sendHtml(lines.join('\n'));
  }

  if (command === 'businesshistory') {
    const [camps, books] = await Promise.all([
      db
        .select()
        .from(promoCampaigns)
        .where(eq(promoCampaigns.advertiserTelegramId, userId))
        .orderBy(desc(promoCampaigns.createdAt))
        .limit(8),
      db
        .select()
        .from(promoBookings)
        .where(eq(promoBookings.advertiserTelegramId, userId))
        .orderBy(desc(promoBookings.createdAt))
        .limit(5),
    ]);

    const lines = ['📜 <b>BUSINESS ACTIVITY HISTORY</b>', ''];
    lines.push('<b>Recent Campaigns:</b>');
    if (camps.length === 0) lines.push('<i>None yet</i>');
    else camps.forEach((c) => lines.push(`• #${c.id} ${escapeHtml(c.title)} [${escapeHtml(c.status)}] — ${c.deliveredCount} sent`));
    lines.push('', '<b>Recent Bookings:</b>');
    if (books.length === 0) lines.push('<i>None yet</i>');
    else books.forEach((b) => lines.push(`• #${b.id} ${escapeHtml(b.channelTitle)} (${escapeHtml(b.slotDate)}) [${escapeHtml(b.status)}]`));
    return sendHtml(lines.join('\n'));
  }

  // ==========================================================
  // 9. AUTOMATIC CAMPAIGN ASSISTANT (GEMINI AI)
  // ==========================================================

  if (command === 'adassistant') {
    return sendHtml(
      `🤖 <b>AUTOMATIC CAMPAIGN ASSISTANT</b>\n\n` +
        `Improve wording, formatting, and campaign planning with honest, policy-compliant AI guidance:\n` +
        `• <code>/suggestad &lt;your product/channel details&gt;</code> — Draft a clear Telegram ad\n` +
        `• <code>/rewritead &lt;existing ad copy&gt;</code> — Polish readability &amp; formatting\n` +
        `• <code>/campaignideas &lt;niche or audience&gt;</code> — Plan a genuine posting schedule\n\n` +
        `<i>AI suggestions strictly avoid invented claims or guaranteed-result promises.</i>`
    );
  }

  if (command === 'suggestad' || command === 'rewritead' || command === 'campaignideas') {
    const input = rawArgsText.trim();
    if (!input) {
      return sendHtml(`⚠️ Usage: <code>/${command} &lt;describe your product, channel, or draft ad&gt;</code>`);
    }
    const prompt =
      command === 'suggestad'
        ? `Draft 1 concise, honest, policy-compliant Telegram advertisement based ONLY on these user details (no invented stats or guaranteed claims):\n${input}`
        : command === 'rewritead'
          ? `Rewrite and format this Telegram ad copy for clarity and engagement without adding unverified claims or guaranteed results:\n${input}`
          : `Suggest 3 honest Telegram promotion campaign planning ideas (angles, posting cadence, and call-to-action tips) for this niche without promising guaranteed metrics:\n${input}`;

    const aiRes = await generateHonestAdAssistantResponse(prompt);
    if (!aiRes.ok) {
      return sendHtml(`⚠️ <b>AI Campaign Assistant Unavailable</b>\n${escapeHtml(aiRes.error)}`);
    }
    const heading =
      command === 'suggestad'
        ? '✨ AI AD SUGGESTION'
        : command === 'rewritead'
          ? '✍️ AI REWRITTEN AD COPY'
          : '💡 AI CAMPAIGN IDEAS';

    return sendHtml(
      `🤖 <b>${heading}</b>\n\n${escapeHtml(aiRes.text)}\n\n<i>Review all details for accuracy before publishing with /createad.</i>`
    );
  }

  return { handled: false, failed: false, reason: 'unhandled_promo_advanced', command };
}

// ============================================================
// CALLBACK QUERY HANDLER FOR ADVANCED ads:* ACTIONS
// ============================================================

export async function handlePromoAdvancedCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('ads:')) {
    return { handled: false, reason: 'not_ads_adv_callback' };
  }

  await ensurePromoAdsTables();
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  const userId = String(callback.from.id);
  const isAdmin = await isAdsAdminOrOwner(callback.from.id);
  if (!chatId || !messageId) {
    await answerTelegramCallbackQuery(callback.id, 'Panel expired.', true);
    return { handled: true, reason: 'ads_adv_cb_missing' };
  }

  const parts = data.split(':');
  const action = parts[1];

  if (action === 'book' && (parts[2] === 'approve' || parts[2] === 'reject')) {
    const bookingId = Number(parts[3]);
    const [booking] = await db.select().from(promoBookings).where(eq(promoBookings.id, bookingId)).limit(1);
    if (!booking) {
      await answerTelegramCallbackQuery(callback.id, 'Booking not found.', true);
      return { handled: true, reason: 'ads_book_missing' };
    }
    const isOwner = isAdmin || booking.channelOwnerTelegramId === userId;
    if (!isOwner) {
      await answerTelegramCallbackQuery(callback.id, 'Only the channel owner or bot admin can approve/reject bookings.', true);
      return { handled: true, reason: 'ads_book_owner_only' };
    }
    const approved = parts[2] === 'approve';
    const nextStatus = approved ? 'approved' : 'rejected';
    await db
      .update(promoBookings)
      .set({
        status: nextStatus,
        approvedAt: approved ? new Date() : null,
        ownerResponseNote: approved ? 'Approved by channel owner' : 'Declined by channel owner',
        updatedAt: new Date(),
      })
      .where(eq(promoBookings.id, booking.id));

    await sendPromoNotification({
      telegramUserId: booking.advertiserTelegramId,
      kind: 'bookingUpdates',
      text: approved
        ? `✅ <b>BOOKING CONFIRMED (#${booking.id})</b>\n\n• Channel: <b>${escapeHtml(booking.channelTitle)}</b>\n• Slot: <code>${escapeHtml(booking.slotDate)} ${escapeHtml(booking.slotTime)} UTC</code>`
        : `❌ <b>BOOKING DECLINED (#${booking.id})</b>\n\n• Channel: <b>${escapeHtml(booking.channelTitle)}</b>\n• Slot: <code>${escapeHtml(booking.slotDate)}</code>`,
    });

    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: approved
        ? `✅ <b>BOOKING #${booking.id} APPROVED</b>\nChannel: <b>${escapeHtml(booking.channelTitle)}</b> · Slot: <code>${escapeHtml(booking.slotDate)}</code>`
        : `❌ <b>BOOKING #${booking.id} REJECTED</b>\nChannel: <b>${escapeHtml(booking.channelTitle)}</b>`,
    });
    await answerTelegramCallbackQuery(callback.id, approved ? 'Booking approved!' : 'Booking rejected.', false);
    return { handled: true, reason: `ads_book_${nextStatus}` };
  }

  if (action === 'market') {
    const page = Math.max(1, Number(parts[2]) || 1);
    const rows = await db
      .select()
      .from(promoMarketplaceListings)
      .where(eq(promoMarketplaceListings.status, 'open'))
      .orderBy(desc(promoMarketplaceListings.createdAt))
      .limit(8)
      .offset((page - 1) * 8);
    const text =
      rows.length === 0
        ? '🛒 <b>AD MARKETPLACE</b>\n\nNo open listings yet. Use <code>/sellad</code> or <code>/postad</code>.'
        : `🛒 <b>AD MARKETPLACE (Page ${page})</b>\n\n` +
          rows
            .map(
              (l) =>
                `• <b>#${l.id}</b> [${escapeHtml(l.category)}] ${escapeHtml(l.title)} — ${
                  l.priceStars > 0 ? `<b>${l.priceStars} ⭐</b>` : escapeHtml(l.priceLabel)
                }`
            )
            .join('\n');
    await editTelegramMessageText({ chatId, messageId, parseMode: 'HTML', text });
    await answerTelegramCallbackQuery(callback.id, 'Marketplace loaded', false);
    return { handled: true, reason: 'ads_cb_market' };
  }

  if (action === 'studio' || action === 'templates') {
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text:
        `🎨 <b>AD DESIGN STUDIO</b>\n\n` +
        `Templates: <code>luxury</code>, <code>kawaii</code>, <code>business</code>, <code>standard</code>\n` +
        `• Apply template: <code>/editad &lt;id&gt; | template | luxury</code>\n` +
        `• Set branding: <code>/adbranding Name | Watermark | #F59E0B</code>\n` +
        `• Render PNG banner: <code>/adimage &lt;id&gt; luxury</code>`,
    });
    await answerTelegramCallbackQuery(callback.id, 'Studio opened', false);
    return { handled: true, reason: 'ads_cb_studio' };
  }

  await answerTelegramCallbackQuery(callback.id, 'Action processed.', false);
  return { handled: true, reason: 'ads_cb_fallback' };
}

// ============================================================
// HTTP ROUTES: REAL CLICK REDIRECT TRACKER, CONVERSIONS & ADMIN EXPORT
// ============================================================

export function registerPromoAdsRoutes(app: Express): void {
  // Real measurable click tracker redirect: GET /r/ad/:trackingCode
  app.get('/r/ad/:trackingCode', async (req, res) => {
    try {
      await ensurePromoAdsTables();
      const trackingCode = String(req.params.trackingCode || '').trim();
      if (!/^[a-zA-Z0-9_-]{6,40}$/.test(trackingCode)) {
        res.status(400).send('Invalid tracking code.');
        return;
      }

      const [ad] = await db
        .select()
        .from(promoAdvertisements)
        .where(eq(promoAdvertisements.trackingCode, trackingCode))
        .limit(1);

      if (!ad) {
        res.status(404).send('Advertisement link not found.');
        return;
      }

      const destUrl = ad.websiteUrl || ad.telegramLink;
      if (!destUrl || !isPublicHttpsUrl(destUrl)) {
        res.status(404).send('No valid destination URL configured for this advertisement.');
        return;
      }

      const ipRaw =
        (typeof req.headers['x-forwarded-for'] === 'string'
          ? req.headers['x-forwarded-for'].split(',')[0].trim()
          : req.socket.remoteAddress) || 'unknown';
      const uaRaw = String(req.headers['user-agent'] || '');
      const visitorHash = crypto
        .createHash('sha256')
        .update(`${ipRaw}:${uaRaw}:${new Date().toISOString().slice(0, 10)}`)
        .digest('hex')
        .slice(0, 24);

      const [activeCamp] = await db
        .select({ id: promoCampaigns.id })
        .from(promoCampaigns)
        .where(and(eq(promoCampaigns.adId, ad.id), eq(promoCampaigns.status, 'active')))
        .orderBy(desc(promoCampaigns.updatedAt))
        .limit(1);

      await db.insert(promoClickEvents).values({
        adId: ad.id,
        campaignId: activeCamp?.id ?? null,
        trackingCode: ad.trackingCode,
        eventType: 'click',
        visitorHash,
        referrer: typeof req.headers.referer === 'string' ? req.headers.referer.slice(0, 200) : null,
      });

      await db
        .update(promoAdvertisements)
        .set({ clickCount: sql`${promoAdvertisements.clickCount} + 1` })
        .where(eq(promoAdvertisements.id, ad.id));

      if (activeCamp) {
        await db
          .update(promoCampaigns)
          .set({ clickCount: sql`${promoCampaigns.clickCount} + 1` })
          .where(eq(promoCampaigns.id, activeCamp.id));
      }

      res.redirect(302, destUrl);
    } catch (err) {
      console.error('[Ads Click Tracker] Error:', err);
      res.status(500).send('Unable to redirect right now.');
    }
  });

  // Verified conversion tracking endpoint (requires valid trackingCode)
  app.post('/api/ads/conversion', async (req, res) => {
    try {
      await ensurePromoAdsTables();
      const trackingCode = String(req.body?.trackingCode || '').trim();
      const valueNum = Number(req.body?.value ?? 0);
      const visitorRef = String(req.body?.visitorId || req.ip || 'anon').slice(0, 120);
      if (!/^[a-zA-Z0-9_-]{6,40}$/.test(trackingCode)) {
        res.status(400).json({ error: 'Valid trackingCode is required.' });
        return;
      }
      const [ad] = await db
        .select()
        .from(promoAdvertisements)
        .where(eq(promoAdvertisements.trackingCode, trackingCode))
        .limit(1);
      if (!ad) {
        res.status(404).json({ error: 'Unknown trackingCode.' });
        return;
      }

      const visitorHash = crypto.createHash('sha256').update(visitorRef).digest('hex').slice(0, 24);
      await db.insert(promoClickEvents).values({
        adId: ad.id,
        trackingCode: ad.trackingCode,
        eventType: 'conversion',
        visitorHash,
        conversionValue: Number.isFinite(valueNum) && valueNum >= 0 ? valueNum.toFixed(2) : '0',
      });
      await db
        .update(promoAdvertisements)
        .set({ conversionCount: sql`${promoAdvertisements.conversionCount} + 1` })
        .where(eq(promoAdvertisements.id, ad.id));

      res.json({ ok: true, adId: ad.id, trackingCode: ad.trackingCode });
    } catch (err) {
      console.error('[Ads Conversion] Error:', err);
      res.status(500).json({ error: 'Unable to record conversion.' });
    }
  });

  // Admin-only CSV export endpoint
  app.get('/api/ads/admin/export', requireAdmin, async (_req, res) => {
    try {
      await ensurePromoAdsTables();
      const rows = await db.select().from(promoCampaigns).orderBy(desc(promoCampaigns.createdAt)).limit(1000);
      const escapeCsv = (v: unknown) => {
        const raw = String(v ?? '');
        const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
        return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
      };
      const csv = [
        'id,ad_id,advertiser_telegram_id,title,status,payment_status,stars_paid,delivered_count,failed_count,verified_reach_total,click_count,conversion_count,created_at',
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
      ].join('\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="krish_ads_campaigns.csv"');
      res.send(csv);
    } catch (err) {
      console.error('[Ads Export] Error:', err);
      res.status(500).json({ error: 'Unable to export ads CSV.' });
    }
  });
}
