import {
  pgTable,
  serial,
  text,
  integer,
  boolean,
  timestamp,
  numeric,
  jsonb,
  index,
} from 'drizzle-orm/pg-core';

// Non-exported reference stub so Drizzle ORM generates the real foreign key to channels(id)
// without re-creating or modifying the existing `channels` table when pushing `promo_*` tables.
const channelsRef = pgTable('channels', {
  id: serial('id').primaryKey(),
});

// ============================================================
// TELEGRAM ADS & PROMOTION SYSTEM + ADVANCED FEATURES (ADDITIVE)
// ============================================================

export const promoPackages = pgTable(
  'promo_packages',
  {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    audienceLabel: text('audience_label').notNull(),
    targetReachMin: integer('target_reach_min').notNull().default(1000),
    description: text('description').notNull().default(''),
    priceStars: integer('price_stars').notNull().default(0),
    priceLabel: text('price_label').notNull().default('Contact Admin'),
    durationDays: integer('duration_days').notNull().default(7),
    maxPosts: integer('max_posts').notNull().default(3),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(10),
    updatedBy: text('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_promo_packages_active_sort').on(table.isActive, table.sortOrder)]
);

export const promoAdvertisements = pgTable(
  'promo_advertisements',
  {
    id: serial('id').primaryKey(),
    advertiserTelegramId: text('advertiser_telegram_id').notNull(),
    advertiserUsername: text('advertiser_username'),
    title: text('title').notNull(),
    mediaType: text('media_type').notNull().default('text'),
    bodyText: text('body_text').notNull().default(''),
    mediaFileId: text('media_file_id'),
    mediaUrl: text('media_url'),
    websiteUrl: text('website_url'),
    telegramLink: text('telegram_link'),
    templateStyle: text('template_style').notNull().default('standard'),
    watermarkText: text('watermark_text'),
    category: text('category').notNull().default('General'),
    status: text('status').notNull().default('pending_review'),
    safetyScore: integer('safety_score').notNull().default(100),
    safetyFlags: jsonb('safety_flags').$type<string[]>().notNull().default([]),
    rejectionReason: text('rejection_reason'),
    reviewedBy: text('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    trackingCode: text('tracking_code').notNull().unique(),
    clickCount: integer('click_count').notNull().default(0),
    conversionCount: integer('conversion_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_promo_ads_advertiser').on(table.advertiserTelegramId, table.createdAt),
    index('idx_promo_ads_status').on(table.status, table.createdAt),
  ]
);

export const promoCampaigns = pgTable(
  'promo_campaigns',
  {
    id: serial('id').primaryKey(),
    adId: integer('ad_id')
      .references(() => promoAdvertisements.id, { onDelete: 'cascade' })
      .notNull(),
    packageId: integer('package_id').references(() => promoPackages.id, { onDelete: 'set null' }),
    advertiserTelegramId: text('advertiser_telegram_id').notNull(),
    title: text('title').notNull(),
    status: text('status').notNull().default('pending_approval'),
    targetDestinationType: text('target_destination_type').notNull().default('channels'),
    targetChatIds: jsonb('target_chat_ids').$type<string[]>().notNull().default([]),
    intervalMinutes: integer('interval_minutes').notNull().default(360),
    timezone: text('timezone').notNull().default('UTC'),
    startAt: timestamp('start_at', { withTimezone: true }),
    endAt: timestamp('end_at', { withTimezone: true }),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    maxDeliveries: integer('max_deliveries').notNull().default(10),
    deliveredCount: integer('delivered_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    verifiedReachTotal: integer('verified_reach_total').notNull().default(0),
    clickCount: integer('click_count').notNull().default(0),
    conversionCount: integer('conversion_count').notNull().default(0),
    paymentStatus: text('payment_status').notNull().default('unpaid'),
    paymentPayload: text('payment_payload'),
    starsPaid: integer('stars_paid').notNull().default(0),
    approvedBy: text('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    rejectionReason: text('rejection_reason'),
    dedupeKey: text('dedupe_key').unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_promo_campaigns_advertiser').on(table.advertiserTelegramId, table.createdAt),
    index('idx_promo_campaigns_status_next').on(table.status, table.nextRunAt),
  ]
);

export const promoDeliveryLogs = pgTable(
  'promo_delivery_logs',
  {
    id: serial('id').primaryKey(),
    campaignId: integer('campaign_id')
      .references(() => promoCampaigns.id, { onDelete: 'cascade' })
      .notNull(),
    adId: integer('ad_id')
      .references(() => promoAdvertisements.id, { onDelete: 'cascade' })
      .notNull(),
    destinationType: text('destination_type').notNull().default('channel'),
    telegramChatId: text('telegram_chat_id').notNull(),
    destinationTitle: text('destination_title').notNull().default('Authorized Destination'),
    audienceSnapshot: integer('audience_snapshot').notNull().default(0),
    status: text('status').notNull().default('sent'),
    telegramMessageId: integer('telegram_message_id'),
    errorCode: integer('error_code'),
    errorMessage: text('error_message'),
    contentHash: text('content_hash').notNull(),
    attempt: integer('attempt').notNull().default(1),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_promo_delivery_campaign').on(table.campaignId, table.createdAt),
    index('idx_promo_delivery_dedupe').on(table.campaignId, table.telegramChatId, table.contentHash),
  ]
);

export const promoSubscriptions = pgTable(
  'promo_subscriptions',
  {
    id: serial('id').primaryKey(),
    telegramUserId: text('telegram_user_id').notNull().unique(),
    username: text('username'),
    planTier: text('plan_tier').notNull().default('free'),
    status: text('status').notNull().default('active'),
    maxActiveCampaigns: integer('max_active_campaigns').notNull().default(1),
    maxScheduledPostsPerDay: integer('max_scheduled_posts_per_day').notNull().default(2),
    starsPaid: integer('stars_paid').notNull().default(0),
    paymentPayload: text('payment_payload'),
    telegramChargeId: text('telegram_charge_id'),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    expiryReminderSentAt: timestamp('expiry_reminder_sent_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_promo_subs_status_exp').on(table.status, table.expiresAt)]
);

export const promoMarketplaceListings = pgTable(
  'promo_marketplace_listings',
  {
    id: serial('id').primaryKey(),
    listingType: text('listing_type').notNull().default('sell_placement'),
    ownerTelegramId: text('owner_telegram_id').notNull(),
    ownerUsername: text('owner_username'),
    channelChatId: text('channel_chat_id'),
    title: text('title').notNull(),
    category: text('category').notNull().default('General'),
    description: text('description').notNull().default(''),
    audienceCount: integer('audience_count').notNull().default(0),
    priceStars: integer('price_stars').notNull().default(0),
    priceLabel: text('price_label').notNull().default('Negotiable'),
    adId: integer('ad_id').references(() => promoAdvertisements.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('open'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_promo_market_status_cat').on(table.status, table.category, table.createdAt),
    index('idx_promo_market_owner').on(table.ownerTelegramId),
  ]
);

export const promoChannelProfiles = pgTable(
  'promo_channel_profiles',
  {
    id: serial('id').primaryKey(),
    channelId: integer('channel_id')
      .references(() => channelsRef.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    telegramChatId: text('telegram_chat_id').notNull().unique(),
    ownerTelegramId: text('owner_telegram_id'),
    category: text('category').notNull().default('General'),
    adSlotsAvailable: integer('ad_slots_available').notNull().default(3),
    slotPriceStars: integer('slot_price_stars').notNull().default(0),
    slotPriceLabel: text('slot_price_label').notNull().default('Contact Owner'),
    acceptsPromos: boolean('accepts_promos').notNull().default(true),
    isVerifiedForAds: boolean('is_verified_for_ads').notNull().default(false),
    verifiedBy: text('verified_by'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_promo_channel_verified').on(table.isVerifiedForAds, table.acceptsPromos)]
);

export const promoBookings = pgTable(
  'promo_bookings',
  {
    id: serial('id').primaryKey(),
    channelChatId: text('channel_chat_id').notNull(),
    channelTitle: text('channel_title').notNull().default('Channel'),
    channelOwnerTelegramId: text('channel_owner_telegram_id'),
    advertiserTelegramId: text('advertiser_telegram_id').notNull(),
    advertiserUsername: text('advertiser_username'),
    adId: integer('ad_id').references(() => promoAdvertisements.id, { onDelete: 'set null' }),
    slotDate: text('slot_date').notNull(),
    slotTime: text('slot_time').notNull().default('18:00'),
    timezone: text('timezone').notNull().default('UTC'),
    priceStars: integer('price_stars').notNull().default(0),
    notes: text('notes').notNull().default(''),
    status: text('status').notNull().default('pending_owner'),
    paymentStatus: text('payment_status').notNull().default('unpaid'),
    paymentPayload: text('payment_payload'),
    ownerResponseNote: text('owner_response_note'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_promo_bookings_advertiser').on(table.advertiserTelegramId, table.createdAt),
    index('idx_promo_bookings_channel_date').on(table.channelChatId, table.slotDate),
  ]
);

export const promoClickEvents = pgTable(
  'promo_click_events',
  {
    id: serial('id').primaryKey(),
    adId: integer('ad_id')
      .references(() => promoAdvertisements.id, { onDelete: 'cascade' })
      .notNull(),
    campaignId: integer('campaign_id').references(() => promoCampaigns.id, { onDelete: 'set null' }),
    trackingCode: text('tracking_code').notNull(),
    eventType: text('event_type').notNull().default('click'),
    visitorHash: text('visitor_hash').notNull(),
    referrer: text('referrer'),
    conversionValue: numeric('conversion_value', { precision: 12, scale: 2 }).default('0'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_promo_clicks_ad_type').on(table.adId, table.eventType, table.createdAt),
    index('idx_promo_clicks_code').on(table.trackingCode),
  ]
);

export const promoReportsAppeals = pgTable(
  'promo_reports_appeals',
  {
    id: serial('id').primaryKey(),
    recordType: text('record_type').notNull().default('report'),
    adId: integer('ad_id').references(() => promoAdvertisements.id, { onDelete: 'set null' }),
    targetTelegramUserId: text('target_telegram_user_id'),
    reporterTelegramUserId: text('reporter_telegram_user_id').notNull(),
    reason: text('reason').notNull(),
    details: text('details').notNull().default(''),
    status: text('status').notNull().default('open'),
    reviewedBy: text('reviewed_by'),
    reviewNotes: text('review_notes'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_promo_reports_status').on(table.recordType, table.status, table.createdAt)]
);

export const promoBusinessProfiles = pgTable('promo_business_profiles', {
  telegramUserId: text('telegram_user_id').primaryKey(),
  businessName: text('business_name').notNull().default(''),
  tagline: text('tagline').notNull().default(''),
  websiteUrl: text('website_url'),
  contactHandle: text('contact_handle'),
  brandColor: text('brand_color').notNull().default('#D97706'),
  watermarkText: text('watermark_text').notNull().default('KRISH PROMO'),
  logoUrl: text('logo_url'),
  isBlocked: boolean('is_blocked').notNull().default(false),
  blockReason: text('block_reason'),
  blockedBy: text('blocked_by'),
  blockedAt: timestamp('blocked_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const promoNotificationPrefs = pgTable('promo_notification_prefs', {
  telegramUserId: text('telegram_user_id').primaryKey(),
  campaignApproval: boolean('campaign_approval').notNull().default(true),
  bookingUpdates: boolean('booking_updates').notNull().default(true),
  paymentAlerts: boolean('payment_alerts').notNull().default(true),
  completionReports: boolean('completion_reports').notNull().default(true),
  failureAlerts: boolean('failure_alerts').notNull().default(true),
  expiryReminders: boolean('expiry_reminders').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});
