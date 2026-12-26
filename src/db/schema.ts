import { relations, sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// 1. User profiles linked to Firebase Auth UID
export const profiles = pgTable('profiles', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull().default(''),
  photoUrl: text('photo_url'),
  telegramHandle: text('telegram_handle'),
  telegramUserId: text('telegram_user_id'),
  role: text('role').notNull().default('member'), // 'admin' | 'moderator' | 'member'
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 2. Verified Telegram groups where the authorized bot is a member
export const groups = pgTable(
  'groups',
  {
    id: serial('id').primaryKey(),
    telegramChatId: text('telegram_chat_id').notNull().unique(), // Real Telegram ID e.g. "-1001234567890"
    title: text('title').notNull(),
    username: text('username'), // Public @username without '@'
    chatType: text('chat_type').notNull().default('supergroup'), // 'group' | 'supergroup'
    description: text('description'),
    countryCode: text('country_code'), // Optional ISO-2 code e.g. 'IN', 'US', 'GB'
    category: text('category').notNull().default('General'),
    memberCount: integer('member_count').notNull().default(0),
    baselineMemberCount: integer('baseline_member_count').notNull().default(0),
    botStatus: text('bot_status').notNull().default('member'), // 'administrator' | 'member' | 'restricted' | 'left' | 'kicked'
    canPinMessages: boolean('can_pin_messages').notNull().default(false),
    canDeleteMessages: boolean('can_delete_messages').notNull().default(false),
    canRestrictMembers: boolean('can_restrict_members').notNull().default(false),
    isVerified: boolean('is_verified').notNull().default(true),
    isActive: boolean('is_active').notNull().default(true),
    rankingEnabled: boolean('ranking_enabled').notNull().default(true),
    allTimeScore: numeric('all_time_score', { precision: 14, scale: 2 }).notNull().default('0'),
    allTimeRank: integer('all_time_rank'),
    previousAllTimeRank: integer('previous_all_time_rank'),
    xp: integer('xp').notNull().default(0),
    level: integer('level').notNull().default(1),
    totalVerifiedEvents: integer('total_verified_events').notNull().default(0),
    totalVerifiedJoins: integer('total_verified_joins').notNull().default(0),
    totalVerifiedLeaves: integer('total_verified_leaves').notNull().default(0),
    registeredByUid: text('registered_by_uid').references(() => profiles.uid, {
      onDelete: 'set null',
    }),
    ownerTelegramId: text('owner_telegram_id'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    lastEventAt: timestamp('last_event_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_groups_all_time_score').on(table.allTimeScore),
    index('idx_groups_is_active').on(table.isActive),
    index('idx_groups_country_code').on(table.countryCode),
    index('idx_groups_registered_by').on(table.registeredByUid),
  ]
);

// 3. Verified activity events collected strictly from Telegram webhooks
export const activityEvents = pgTable(
  'activity_events',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUpdateId: bigint('telegram_update_id', { mode: 'number' }).notNull().unique(),
    telegramMessageId: bigint('telegram_message_id', { mode: 'number' }),
    actorHash: text('actor_hash').notNull(), // SHA-256 hash of Telegram user ID (privacy preserving)
    eventType: text('event_type').notNull(), // 'message' | 'member_join' | 'member_leave' | 'bot_status'
    contentLength: integer('content_length').notNull().default(0),
    pointsAwarded: numeric('points_awarded', { precision: 10, scale: 2 }).notNull().default('0'),
    isAccepted: boolean('is_accepted').notNull().default(true),
    rejectionReason: text('rejection_reason'), // e.g. 'cooldown_spam', 'daily_user_cap', 'too_short', 'bot_sender', 'anti_flood'
    eventDate: text('event_date').notNull(), // UTC YYYY-MM-DD
    eventWeek: text('event_week').notNull(), // ISO YYYY-Www
    eventMonth: text('event_month').notNull(), // YYYY-MM
    eventTimestamp: timestamp('event_timestamp', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_activity_group_date').on(table.groupId, table.eventDate),
    index('idx_activity_group_actor_ts').on(table.groupId, table.actorHash, table.eventTimestamp),
    index('idx_activity_event_type').on(table.eventType),
  ]
);

// 4. Configurable server-side verified scoring rules
export const scoreRules = pgTable('score_rules', {
  id: serial('id').primaryKey(),
  ruleKey: text('rule_key').notNull().unique(),
  label: text('label').notNull(),
  description: text('description').notNull(),
  value: numeric('value', { precision: 10, scale: 2 }).notNull(),
  unit: text('unit').notNull().default('points'),
  isActive: boolean('is_active').notNull().default(true),
  updatedByUid: text('updated_by_uid').references(() => profiles.uid, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 5. Daily aggregated verified scores per group
export const dailyScores = pgTable(
  'daily_scores',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    scoreDate: text('score_date').notNull(), // YYYY-MM-DD UTC
    messageCount: integer('message_count').notNull().default(0),
    activeParticipants: integer('active_participants').notNull().default(0),
    verifiedJoins: integer('verified_joins').notNull().default(0),
    verifiedLeaves: integer('verified_leaves').notNull().default(0),
    rejectedSpamCount: integer('rejected_spam_count').notNull().default(0),
    activityPoints: numeric('activity_points', { precision: 12, scale: 2 }).notNull().default('0'),
    participationPoints: numeric('participation_points', { precision: 12, scale: 2 })
      .notNull()
      .default('0'),
    growthPoints: numeric('growth_points', { precision: 12, scale: 2 }).notNull().default('0'),
    totalScore: numeric('total_score', { precision: 14, scale: 2 }).notNull().default('0'),
    rank: integer('rank'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_daily_scores_group_date').on(table.groupId, table.scoreDate),
    index('idx_daily_scores_date_score').on(table.scoreDate, table.totalScore),
  ]
);

// 6. Weekly aggregated verified scores per group
export const weeklyScores = pgTable(
  'weekly_scores',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    scoreWeek: text('score_week').notNull(), // ISO YYYY-Www
    messageCount: integer('message_count').notNull().default(0),
    activeParticipants: integer('active_participants').notNull().default(0),
    verifiedJoins: integer('verified_joins').notNull().default(0),
    verifiedLeaves: integer('verified_leaves').notNull().default(0),
    activityPoints: numeric('activity_points', { precision: 12, scale: 2 }).notNull().default('0'),
    participationPoints: numeric('participation_points', { precision: 12, scale: 2 })
      .notNull()
      .default('0'),
    growthPoints: numeric('growth_points', { precision: 12, scale: 2 }).notNull().default('0'),
    totalScore: numeric('total_score', { precision: 14, scale: 2 }).notNull().default('0'),
    rank: integer('rank'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_weekly_scores_group_week').on(table.groupId, table.scoreWeek),
    index('idx_weekly_scores_week_score').on(table.scoreWeek, table.totalScore),
  ]
);

// 7. Monthly aggregated verified scores per group
export const monthlyScores = pgTable(
  'monthly_scores',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    scoreMonth: text('score_month').notNull(), // YYYY-MM
    messageCount: integer('message_count').notNull().default(0),
    activeParticipants: integer('active_participants').notNull().default(0),
    verifiedJoins: integer('verified_joins').notNull().default(0),
    verifiedLeaves: integer('verified_leaves').notNull().default(0),
    activityPoints: numeric('activity_points', { precision: 12, scale: 2 }).notNull().default('0'),
    participationPoints: numeric('participation_points', { precision: 12, scale: 2 })
      .notNull()
      .default('0'),
    growthPoints: numeric('growth_points', { precision: 12, scale: 2 }).notNull().default('0'),
    totalScore: numeric('total_score', { precision: 14, scale: 2 }).notNull().default('0'),
    rank: integer('rank'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_monthly_scores_group_month').on(table.groupId, table.scoreMonth),
    index('idx_monthly_scores_month_score').on(table.scoreMonth, table.totalScore),
  ]
);

// 8. Point-in-time ranking snapshots for verifiable rank history
export const rankingSnapshots = pgTable(
  'ranking_snapshots',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    periodType: text('period_type').notNull(), // 'daily' | 'weekly' | 'monthly' | 'all_time'
    periodKey: text('period_key').notNull(),
    rank: integer('rank').notNull(),
    previousRank: integer('previous_rank'),
    totalScore: numeric('total_score', { precision: 14, scale: 2 }).notNull().default('0'),
    memberCount: integer('member_count').notNull().default(0),
    activeParticipants: integer('active_participants').notNull().default(0),
    capturedAt: timestamp('captured_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_snapshots_group_period').on(table.groupId, table.periodType, table.capturedAt),
    index('idx_snapshots_period_captured').on(table.periodType, table.capturedAt),
  ]
);

// 9. Immutable security and administrative audit logs
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUid: text('actor_uid'),
    actorEmail: text('actor_email'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    status: text('status').notNull().default('success'), // 'success' | 'rejected' | 'error'
    details: jsonb('details'),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_audit_logs_created').on(table.createdAt),
    index('idx_audit_logs_action').on(table.action),
  ]
);

// 10. Registered authorized Telegram channels for Channel Broadcast
export const channels = pgTable(
  'channels',
  {
    id: serial('id').primaryKey(),
    telegramChatId: text('telegram_chat_id').notNull().unique(),
    title: text('title').notNull(),
    username: text('username'),
    description: text('description'),
    countryCode: text('country_code'),
    category: text('category').notNull().default('General'),
    memberCount: integer('member_count').notNull().default(0),
    botStatus: text('bot_status').notNull().default('administrator'),
    canPostMessages: boolean('can_post_messages').notNull().default(false),
    canPinMessages: boolean('can_pin_messages').notNull().default(false),
    isAuthorized: boolean('is_authorized').notNull().default(true),
    isActive: boolean('is_active').notNull().default(true),
    registeredByUid: text('registered_by_uid').references(() => profiles.uid, {
      onDelete: 'set null',
    }),
    ownerTelegramId: text('owner_telegram_id'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_channels_is_active').on(table.isActive),
    index('idx_channels_registered_by').on(table.registeredByUid),
  ]
);

// 11. Persistent broadcast jobs (Group Broadcast & Channel Broadcast)
export const broadcastJobs = pgTable(
  'broadcast_jobs',
  {
    id: serial('id').primaryKey(),
    title: text('title').notNull().default(''),
    targetType: text('target_type').notNull(), // 'group' | 'channel'
    selectionMode: text('selection_mode').notNull().default('all'), // 'all' | 'selected'
    messageType: text('message_type').notNull().default('text'), // 'text' | 'photo' | 'video' | 'document'
    textContent: text('text_content').notNull().default(''),
    mediaSource: text('media_source'), // 'file_id' | 'upload' | 'url' | null
    mediaRef: text('media_ref'),
    mediaFilename: text('media_filename'),
    mediaMimeType: text('media_mime_type'),
    inlineButtons: jsonb('inline_buttons'), // Array<Array<{ text: string; url: string }>>
    pinMessage: boolean('pin_message').notNull().default(false),
    dryRun: boolean('dry_run').notNull().default(false),
    status: text('status').notNull().default('awaiting_confirmation'), // 'draft' | 'awaiting_confirmation' | 'scheduled' | 'running' | 'paused' | 'completed' | 'stopped' | 'cancelled' | 'failed'
    totalRecipients: integer('total_recipients').notNull().default(0),
    sentCount: integer('sent_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    scheduledFor: timestamp('scheduled_for', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdByUid: text('created_by_uid').references(() => profiles.uid, {
      onDelete: 'set null',
    }),
    createdByTelegramId: text('created_by_telegram_id'),
    source: text('source').notNull().default('dashboard'), // 'dashboard' | 'telegram'
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_broadcast_jobs_status').on(table.status),
    index('idx_broadcast_jobs_target_type').on(table.targetType),
    index('idx_broadcast_jobs_scheduled_for').on(table.scheduledFor),
    index('idx_broadcast_jobs_created_by').on(table.createdByUid),
  ]
);

// 12. Per-destination broadcast recipients with unique constraint preventing duplicate delivery
export const broadcastRecipients = pgTable(
  'broadcast_recipients',
  {
    id: serial('id').primaryKey(),
    jobId: integer('job_id')
      .references(() => broadcastJobs.id, { onDelete: 'cascade' })
      .notNull(),
    destinationType: text('destination_type').notNull(), // 'group' | 'channel'
    destinationId: integer('destination_id').notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    destinationTitle: text('destination_title').notNull(),
    status: text('status').notNull().default('pending'), // 'pending' | 'sending' | 'sent' | 'failed' | 'skipped' | 'dry_run_ok'
    telegramMessageId: bigint('telegram_message_id', { mode: 'number' }),
    pinned: boolean('pinned').notNull().default(false),
    pinError: text('pin_error'),
    errorCode: integer('error_code'),
    errorMessage: text('error_message'),
    retryCount: integer('retry_count').notNull().default(0),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_broadcast_recipients_job_chat').on(table.jobId, table.telegramChatId),
    index('idx_broadcast_recipients_job_status').on(table.jobId, table.status),
  ]
);

// 13. Persistent delivery & lifecycle logs for every broadcast job
export const broadcastLogs = pgTable(
  'broadcast_logs',
  {
    id: serial('id').primaryKey(),
    jobId: integer('job_id')
      .references(() => broadcastJobs.id, { onDelete: 'cascade' })
      .notNull(),
    recipientId: integer('recipient_id').references(() => broadcastRecipients.id, {
      onDelete: 'set null',
    }),
    telegramChatId: text('telegram_chat_id'),
    level: text('level').notNull().default('info'), // 'info' | 'warn' | 'error'
    event: text('event').notNull(),
    message: text('message').notNull(),
    details: jsonb('details'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_broadcast_logs_job_created').on(table.jobId, table.createdAt),
    index('idx_broadcast_logs_event').on(table.event),
  ]
);

// 14. Group management & moderation configuration per verified group
export const groupSettings = pgTable(
  'group_settings',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    welcomeEnabled: boolean('welcome_enabled').notNull().default(false),
    welcomeMessage: text('welcome_message')
      .notNull()
      .default('Welcome {user} to {group}! Please review the group rules with /rules.'),
    goodbyeEnabled: boolean('goodbye_enabled').notNull().default(false),
    goodbyeMessage: text('goodbye_message')
      .notNull()
      .default('{user} has left {group}.'),
    antiSpamEnabled: boolean('anti_spam_enabled').notNull().default(true),
    antiFloodEnabled: boolean('anti_flood_enabled').notNull().default(false),
    floodMaxMessages: integer('flood_max_messages').notNull().default(6),
    floodWindowSeconds: integer('flood_window_seconds').notNull().default(10),
    deleteFloodMessages: boolean('delete_flood_messages').notNull().default(false),
    antiLinkEnabled: boolean('anti_link_enabled').notNull().default(false),
    locks: jsonb('locks').$type<Record<string, boolean>>(),
    tagCooldownSeconds: integer('tag_cooldown_seconds').notNull().default(60),
    tagBatchSize: integer('tag_batch_size').notNull().default(5),
    tagDelayMs: integer('tag_delay_ms').notNull().default(1500),
    tagDefaultMessage: text('tag_default_message').notNull().default(''),
    rulesText: text('rules_text').notNull().default(''),
    moderationLogEnabled: boolean('moderation_log_enabled').notNull().default(true),
    rankingEnabled: boolean('ranking_enabled').notNull().default(true),
    gamesEnabled: boolean('games_enabled').notNull().default(true),
    pointsPerMessage: integer('points_per_message').notNull().default(1),
    gameRewardPoints: integer('game_reward_points').notNull().default(25),
    adminOnlyGames: boolean('admin_only_games').notNull().default(true),
    updatedByUid: text('updated_by_uid').references(() => profiles.uid, {
      onDelete: 'set null',
    }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  }
);

// 15. User-submitted moderation & group integrity reports
export const groupReports = pgTable(
  'group_reports',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    reporterUid: text('reporter_uid').references(() => profiles.uid, {
      onDelete: 'set null',
    }),
    reporterEmail: text('reporter_email'),
    reason: text('reason').notNull(), // 'spam' | 'fake_activity' | 'abuse' | 'broken_bot' | 'other'
    details: text('details').notNull(),
    status: text('status').notNull().default('open'), // 'open' | 'investigating' | 'resolved' | 'dismissed'
    resolutionNote: text('resolution_note'),
    resolvedByUid: text('resolved_by_uid').references(() => profiles.uid, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_group_reports_status').on(table.status),
    index('idx_group_reports_group').on(table.groupId),
  ]
);

// 16. Verified achievement badges earned from real Telegram milestones
export const achievements = pgTable(
  'achievements',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    ownerUid: text('owner_uid').references(() => profiles.uid, {
      onDelete: 'set null',
    }),
    badgeKey: text('badge_key').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    tier: text('tier').notNull().default('bronze'), // 'bronze' | 'silver' | 'gold' | 'platinum'
    unlockedAt: timestamp('unlocked_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_achievements_group_badge').on(table.groupId, table.badgeKey),
    index('idx_achievements_owner').on(table.ownerUid),
  ]
);

// 17. User notification center items
export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    type: text('type').notNull().default('system'), // 'broadcast' | 'ranking' | 'connection' | 'report' | 'system'
    title: text('title').notNull(),
    message: text('message').notNull(),
    linkPath: text('link_path'),
    isRead: boolean('is_read').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_notifications_user_read').on(table.userUid, table.isRead, table.createdAt),
  ]
);

// 18. Account-level permissions and broadcast quotas per user
export const userPermissions = pgTable('user_permissions', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid')
    .references(() => profiles.uid, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  canBroadcastGroups: boolean('can_broadcast_groups').notNull().default(true),
  canBroadcastChannels: boolean('can_broadcast_channels').notNull().default(true),
  canConnectDestinations: boolean('can_connect_destinations').notNull().default(true),
  dailyBroadcastLimit: integer('daily_broadcast_limit').notNull().default(10),
  maxRecipientsPerJob: integer('max_recipients_per_job').notNull().default(25),
  maxDestinations: integer('max_destinations').notNull().default(20),
  updatedByUid: text('updated_by_uid').references(() => profiles.uid, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 19. Platform system settings (e.g. maintenance mode)
export const systemSettings = pgTable('system_settings', {
  id: serial('id').primaryKey(),
  settingKey: text('setting_key').notNull().unique(),
  settingValue: jsonb('setting_value').notNull(),
  updatedByUid: text('updated_by_uid').references(() => profiles.uid, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 20. Connected Telegram Bots (Multi-Bot Clone Manager — encrypted tokens strictly server-side)
export const connectedBots = pgTable(
  'connected_bots',
  {
    id: serial('id').primaryKey(),
    telegramBotId: text('telegram_bot_id').notNull().unique(),
    username: text('username'),
    firstName: text('first_name').notNull(),
    displayName: text('display_name').notNull(),
    encryptedToken: text('encrypted_token').notNull(),
    tokenFingerprint: text('token_fingerprint').notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
    isActive: boolean('is_active').notNull().default(false),
    healthStatus: text('health_status').notNull().default('pending'), // 'healthy' | 'degraded' | 'error' | 'pending'
    runtimeMode: text('runtime_mode').notNull().default('stopped'), // 'polling' | 'webhook' | 'stopped'
    runtimeStatus: text('runtime_status').notNull().default('pending'), // 'pending' | 'starting' | 'active' | 'stopped' | 'conflict' | 'error'
    canJoinGroups: boolean('can_join_groups').notNull().default(true),
    canReadAllGroupMessages: boolean('can_read_all_group_messages').notNull().default(false),
    webhookUrl: text('webhook_url'),
    webhookSecretHash: text('webhook_secret_hash'),
    encryptedWebhookSecret: text('encrypted_webhook_secret'),
    featureVersion: text('feature_version'),
    commandsSyncedAt: timestamp('commands_synced_at', { withTimezone: true }),
    featuresSyncedAt: timestamp('features_synced_at', { withTimezone: true }),
    lastPollAt: timestamp('last_poll_at', { withTimezone: true }),
    lastUpdateId: bigint('last_update_id', { mode: 'number' }),
    startVerifiedAt: timestamp('start_verified_at', { withTimezone: true }),
    totalUpdatesProcessed: integer('total_updates_processed').notNull().default(0),
    totalCommandsProcessed: integer('total_commands_processed').notNull().default(0),
    ownerUid: text('owner_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    ownerTelegramId: text('owner_telegram_id'),
    totalBroadcasts: integer('total_broadcasts').notNull().default(0),
    totalDeliveries: integer('total_deliveries').notNull().default(0),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_connected_bots_owner_uid').on(table.ownerUid),
    index('idx_connected_bots_owner_tg').on(table.ownerTelegramId),
    index('idx_connected_bots_active').on(table.isActive),
    index('idx_connected_bots_runtime_status').on(table.runtimeStatus),
  ]
);

// 21. Per-bot configuration settings
export const botSettings = pgTable('bot_settings', {
  id: serial('id').primaryKey(),
  botId: integer('bot_id')
    .references(() => connectedBots.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  welcomeMessage: text('welcome_message')
    .notNull()
    .default('Welcome to KRISH GROUP RANKING PRO! Use /leaderboard and /help to get started.'),
  broadcastFooter: text('broadcast_footer').notNull().default(''),
  autoSyncCommands: boolean('auto_sync_commands').notNull().default(true),
  rateLimitPerSec: integer('rate_limit_per_sec').notNull().default(20),
  allowGroupBroadcast: boolean('allow_group_broadcast').notNull().default(true),
  allowChannelBroadcast: boolean('allow_channel_broadcast').notNull().default(true),
  maintenanceEnabled: boolean('maintenance_enabled').notNull().default(false),
  maintenanceMessage: text('maintenance_message').notNull().default(''),
  enabledModules: jsonb('enabled_modules').$type<{
    ranking: boolean;
    groupManagement: boolean;
    broadcast: boolean;
    music: boolean;
    rewards: boolean;
    analytics: boolean;
  }>(),
  cloneAdminTelegramIds: jsonb('clone_admin_telegram_ids').$type<string[]>(),
  updatedByUid: text('updated_by_uid').references(() => profiles.uid, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 22. Bot ownership & active clone selection per user/Telegram account
export const botOwners = pgTable(
  'bot_owners',
  {
    id: serial('id').primaryKey(),
    botId: integer('bot_id')
      .references(() => connectedBots.id, { onDelete: 'cascade' })
      .notNull(),
    userUid: text('user_uid').references(() => profiles.uid, { onDelete: 'cascade' }),
    telegramUserId: text('telegram_user_id'),
    role: text('role').notNull().default('owner'), // 'owner' | 'manager'
    isActiveSelection: boolean('is_active_selection').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_bot_owners_bot').on(table.botId),
    index('idx_bot_owners_user_uid').on(table.userUid),
    index('idx_bot_owners_tg').on(table.telegramUserId),
  ]
);

// 23. Bot-to-Group verified membership & permission mapping
export const botGroups = pgTable(
  'bot_groups',
  {
    id: serial('id').primaryKey(),
    botId: integer('bot_id')
      .references(() => connectedBots.id, { onDelete: 'cascade' })
      .notNull(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    botStatus: text('bot_status').notNull().default('member'),
    canPinMessages: boolean('can_pin_messages').notNull().default(false),
    canDeleteMessages: boolean('can_delete_messages').notNull().default(false),
    isAuthorized: boolean('is_authorized').notNull().default(true),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_bot_groups_bot_group').on(table.botId, table.groupId),
    index('idx_bot_groups_bot').on(table.botId),
  ]
);

// 24. Bot-to-Channel verified admin & posting permission mapping
export const botChannels = pgTable(
  'bot_channels',
  {
    id: serial('id').primaryKey(),
    botId: integer('bot_id')
      .references(() => connectedBots.id, { onDelete: 'cascade' })
      .notNull(),
    channelId: integer('channel_id')
      .references(() => channels.id, { onDelete: 'cascade' })
      .notNull(),
    botStatus: text('bot_status').notNull().default('administrator'),
    canPostMessages: boolean('can_post_messages').notNull().default(false),
    canPinMessages: boolean('can_pin_messages').notNull().default(false),
    isAuthorized: boolean('is_authorized').notNull().default(true),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_bot_channels_bot_channel').on(table.botId, table.channelId),
    index('idx_bot_channels_bot').on(table.botId),
  ]
);

// 24b. Isolated per-clone operational & runtime logs (never stores raw tokens)
export const botLogs = pgTable(
  'bot_logs',
  {
    id: serial('id').primaryKey(),
    botId: integer('bot_id')
      .references(() => connectedBots.id, { onDelete: 'cascade' })
      .notNull(),
    level: text('level').notNull().default('info'), // 'info' | 'warn' | 'error'
    event: text('event').notNull(),
    message: text('message').notNull(),
    details: jsonb('details'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_bot_logs_bot_created').on(table.botId, table.createdAt),
    index('idx_bot_logs_level').on(table.level),
  ]
);

// 24c. Isolated per-clone user registry (never mixes users across clones)
export const botUsers = pgTable(
  'bot_users',
  {
    id: serial('id').primaryKey(),
    botId: integer('bot_id')
      .references(() => connectedBots.id, { onDelete: 'cascade' })
      .notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    firstName: text('first_name'),
    lastName: text('last_name'),
    isPrivateChatStarted: boolean('is_private_chat_started').notNull().default(false),
    commandCount: integer('command_count').notNull().default(0),
    lastInteractionAt: timestamp('last_interaction_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_bot_users_bot_tg').on(table.botId, table.telegramUserId),
    index('idx_bot_users_bot').on(table.botId),
  ]
);

// 25. Permanent Feature Requests, Bug Reports & Improvements tracker
export const featureRequests = pgTable(
  'feature_requests',
  {
    id: serial('id').primaryKey(),
    requestType: text('request_type').notNull().default('feature'), // 'feature' | 'bug' | 'improvement'
    title: text('title').notNull(),
    description: text('description').notNull(),
    status: text('status').notNull().default('submitted'), // 'submitted' | 'under_review' | 'planned' | 'in_development' | 'testing' | 'released' | 'rejected'
    priority: text('priority').notNull().default('normal'), // 'low' | 'normal' | 'high'
    votesCount: integer('votes_count').notNull().default(1),
    submitterUid: text('submitter_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    submitterEmail: text('submitter_email'),
    submitterTelegramId: text('submitter_telegram_id'),
    submitterTelegramUsername: text('submitter_telegram_username'),
    adminNotes: text('admin_notes'),
    targetVersion: text('target_version'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_feature_requests_status').on(table.status),
    index('idx_feature_requests_type').on(table.requestType),
    index('idx_feature_requests_created').on(table.createdAt),
  ]
);

// 26. Admin-published Platform Releases, Release Notes & Maintenance Announcements
export const releases = pgTable(
  'releases',
  {
    id: serial('id').primaryKey(),
    version: text('version').notNull().unique(),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    releaseType: text('release_type').notNull().default('minor'), // 'major' | 'minor' | 'patch' | 'maintenance'
    changelogItems: jsonb('changelog_items').notNull(), // string[]
    isPublished: boolean('is_published').notNull().default(true),
    isMaintenanceNotice: boolean('is_maintenance_notice').notNull().default(false),
    publishedByUid: text('published_by_uid').references(() => profiles.uid, {
      onDelete: 'set null',
    }),
    publishedAt: timestamp('published_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_releases_published_at').on(table.publishedAt),
  ]
);

// 27. Verified Telegram users who interacted with the bot (DM opt-in for /ucast, /acast, /blockuser, /userinfo)
export const telegramUsers = pgTable(
  'telegram_users',
  {
    id: serial('id').primaryKey(),
    telegramUserId: text('telegram_user_id').notNull().unique(),
    username: text('username'),
    firstName: text('first_name').notNull().default(''),
    lastName: text('last_name'),
    canReceiveDm: boolean('can_receive_dm').notNull().default(false),
    isBlocked: boolean('is_blocked').notNull().default(false),
    blockReason: text('block_reason'),
    blockedByUid: text('blocked_by_uid').references(() => profiles.uid, {
      onDelete: 'set null',
    }),
    blockedAt: timestamp('blocked_at', { withTimezone: true }),
    lastChatId: text('last_chat_id'),
    lastInteractionAt: timestamp('last_interaction_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_telegram_users_dm').on(table.canReceiveDm, table.isBlocked),
    index('idx_telegram_users_username').on(table.username),
  ]
);

// 28. Persistent per-group moderation warnings (/warn, /warnings, /resetwarns)
export const groupWarnings = pgTable(
  'group_warnings',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    targetTelegramUserId: text('target_telegram_user_id').notNull(),
    targetName: text('target_name').notNull().default('Member'),
    reason: text('reason').notNull().default('Group rule violation'),
    issuedByTelegramUserId: text('issued_by_telegram_user_id'),
    issuedByName: text('issued_by_name'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_group_warnings_group_target').on(
      table.groupId,
      table.targetTelegramUserId,
      table.isActive
    ),
  ]
);

// 29. Persistent per-group chat lock state (/lock, /unlock)
export const groupLocks = pgTable('group_locks', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id')
    .references(() => groups.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  telegramChatId: text('telegram_chat_id').notNull(),
  isLocked: boolean('is_locked').notNull().default(false),
  lockScope: text('lock_scope').notNull().default('all'), // 'all' | 'media' | 'links' | 'polls'
  lockedByTelegramUserId: text('locked_by_telegram_user_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// ============================================================
// ULTIMATE MUSIC SYSTEM TABLES (v3.2 — Backward-Compatible)
// ============================================================

// 30. Uploaded & Authorized Audio Track Library (metadata only — binary files stored in object/file storage)
export const musicTracks = pgTable(
  'music_tracks',
  {
    id: serial('id').primaryKey(),
    title: text('title').notNull(),
    artist: text('artist').notNull().default('Unknown Artist'),
    album: text('album').notNull().default('Single'),
    category: text('category').notNull().default('General'),
    sourceType: text('source_type').notNull().default('upload'), // 'upload' | 'url' | 'telegram_file'
    storageBackend: text('storage_backend').notNull().default('local_disk'), // 'local_disk' | 'firebase_storage' | 'external_url' | 'telegram_file'
    storageKey: text('storage_key'), // Confined safe filename or Firebase Storage object path
    externalUrl: text('external_url'), // Authorized public HTTPS audio URL when sourceType = 'url'
    telegramFileId: text('telegram_file_id'), // Cached Telegram audio file_id for instant /song delivery
    coverStorageKey: text('cover_storage_key'),
    coverUrl: text('cover_url'),
    mimeType: text('mime_type').notNull().default('audio/mpeg'),
    fileSizeBytes: integer('file_size_bytes').notNull().default(0),
    durationSeconds: integer('duration_seconds').notNull().default(0),
    visibility: text('visibility').notNull().default('public'), // 'public' | 'private'
    copyrightConfirmed: boolean('copyright_confirmed').notNull().default(true),
    ownerUid: text('owner_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    ownerTelegramId: text('owner_telegram_id'),
    playCount: integer('play_count').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('music_tracks_owner_idx').on(table.ownerUid),
    index('music_tracks_category_idx').on(table.category),
    index('music_tracks_visibility_idx').on(table.visibility, table.isActive),
  ]
);

// 31. User & Shared Music Playlists
export const musicPlaylists = pgTable(
  'music_playlists',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description'),
    coverUrl: text('cover_url'),
    isPublic: boolean('is_public').notNull().default(true),
    ownerUid: text('owner_uid').references(() => profiles.uid, { onDelete: 'cascade' }),
    ownerTelegramId: text('owner_telegram_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('music_playlists_owner_idx').on(table.ownerUid)]
);

// 32. Playlist <-> Track Ordered Join Table
export const musicPlaylistTracks = pgTable(
  'music_playlist_tracks',
  {
    id: serial('id').primaryKey(),
    playlistId: integer('playlist_id')
      .references(() => musicPlaylists.id, { onDelete: 'cascade' })
      .notNull(),
    trackId: integer('track_id')
      .references(() => musicTracks.id, { onDelete: 'cascade' })
      .notNull(),
    position: integer('position').notNull().default(0),
    addedByUid: text('added_by_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    addedAt: timestamp('added_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('music_playlist_track_unique_idx').on(table.playlistId, table.trackId),
    index('music_playlist_tracks_order_idx').on(table.playlistId, table.position),
  ]
);

// 33. Separate Website & Telegram Voice Playback History
export const musicPlaybackHistory = pgTable(
  'music_playback_history',
  {
    id: serial('id').primaryKey(),
    trackId: integer('track_id').references(() => musicTracks.id, { onDelete: 'set null' }),
    trackTitle: text('track_title').notNull(),
    trackArtist: text('track_artist').notNull().default('Unknown Artist'),
    sessionSource: text('session_source').notNull().default('web'), // 'web' | 'telegram_vc' | 'telegram_song'
    userUid: text('user_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    telegramUserId: text('telegram_user_id'),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    durationSeconds: integer('duration_seconds').notNull().default(0),
    playedAt: timestamp('played_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('music_history_played_idx').on(table.playedAt),
    index('music_history_user_idx').on(table.userUid, table.playedAt),
  ]
);

// 34. Active Telegram Group Voice Chat Playback Sessions (Real Worker State)
export const musicVoiceSessions = pgTable(
  'music_voice_sessions',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    telegramChatId: text('telegram_chat_id').notNull().unique(),
    status: text('status').notNull().default('idle'), // 'idle' | 'playing' | 'paused' | 'stopped' | 'worker_offline' | 'error'
    currentTrackId: integer('current_track_id').references(() => musicTracks.id, {
      onDelete: 'set null',
    }),
    currentTitle: text('current_title'),
    currentArtist: text('current_artist'),
    currentSourceUrl: text('current_source_url'),
    currentDurationSeconds: integer('current_duration_seconds').notNull().default(0),
    positionSeconds: integer('position_seconds').notNull().default(0),
    volume: integer('volume').notNull().default(100), // 1 - 200
    isMuted: boolean('is_muted').notNull().default(false),
    loopMode: text('loop_mode').notNull().default('off'), // 'off' | 'track' | 'queue'
    isShuffled: boolean('is_shuffled').notNull().default(false),
    startedByTelegramUserId: text('started_by_telegram_user_id'),
    startedByName: text('started_by_name'),
    workerSessionId: text('worker_session_id'),
    lastError: text('last_error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('music_voice_sessions_status_idx').on(table.status)]
);

// 35. Persistent Per-Group Voice Chat Queue Items
export const musicQueueItems = pgTable(
  'music_queue_items',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    trackId: integer('track_id').references(() => musicTracks.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    artist: text('artist').notNull().default('Unknown Artist'),
    sourceType: text('source_type').notNull().default('upload'),
    sourceRef: text('source_ref').notNull(), // Stream URL or storage key resolved by server
    durationSeconds: integer('duration_seconds').notNull().default(0),
    position: integer('position').notNull().default(0),
    requestedByTelegramUserId: text('requested_by_telegram_user_id'),
    requestedByName: text('requested_by_name'),
    status: text('status').notNull().default('queued'), // 'queued' | 'playing' | 'played' | 'skipped' | 'removed'
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('music_queue_group_status_idx').on(table.groupId, table.status, table.position),
  ]
);

// 36. Per-Group Authorized Music Settings (/musicsettings)
export const musicGroupSettings = pgTable('music_group_settings', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id')
    .references(() => groups.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  musicEnabled: boolean('music_enabled').notNull().default(true),
  adminsOnlyControl: boolean('admins_only_control').notNull().default(false),
  allowExternalUrls: boolean('allow_external_urls').notNull().default(true),
  defaultVolume: integer('default_volume').notNull().default(100),
  maxVolume: integer('max_volume').notNull().default(200),
  maxQueueSize: integer('max_queue_size').notNull().default(50),
  autoLeaveMinutes: integer('auto_leave_minutes').notNull().default(5),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 37. Structured Music System Audit & Worker Diagnostic Logs (/musiclogs)
export const musicLogs = pgTable(
  'music_logs',
  {
    id: serial('id').primaryKey(),
    level: text('level').notNull().default('info'), // 'info' | 'warn' | 'error'
    event: text('event').notNull(),
    message: text('message').notNull(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    trackId: integer('track_id').references(() => musicTracks.id, { onDelete: 'set null' }),
    actorUid: text('actor_uid'),
    actorTelegramId: text('actor_telegram_id'),
    details: jsonb('details'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('music_logs_created_idx').on(table.createdAt)]
);

// ============================================================
// COMPLETE TAG SYSTEM & GROUP MANAGEMENT UPGRADE TABLES (v4.0)
// ============================================================

// 38. Verified Observed Telegram Group Members (populated from real messages, commands & chat_member events)
export const groupMembers = pgTable(
  'group_members',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    firstName: text('first_name').notNull().default('Member'),
    lastName: text('last_name'),
    isBot: boolean('is_bot').notNull().default(false),
    isAdmin: boolean('is_admin').notNull().default(false),
    status: text('status').notNull().default('member'), // 'creator' | 'administrator' | 'member' | 'restricted' | 'left' | 'kicked'
    messageCount: integer('message_count').notNull().default(0),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_group_members_group_user').on(table.groupId, table.telegramUserId),
    index('idx_group_members_group_last_seen').on(table.groupId, table.lastSeenAt),
    index('idx_group_members_chat_user').on(table.telegramChatId, table.telegramUserId),
  ]
);

// 39. Persistent Group Tagging Tasks & Audit Logs (isolated per group & bot)
export const tagTasks = pgTable(
  'tag_tasks',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    botId: integer('bot_id').references(() => connectedBots.id, { onDelete: 'set null' }),
    tagType: text('tag_type').notNull().default('all'), // 'all' | 'admins' | 'owner' | 'online'
    status: text('status').notNull().default('running'), // 'running' | 'paused' | 'completed' | 'stopped' | 'cancelled' | 'failed'
    source: text('source').notNull().default('telegram'), // 'telegram' | 'web'
    startedByTelegramId: text('started_by_telegram_id').notNull(),
    startedByName: text('started_by_name').notNull().default('Admin'),
    reasonMessage: text('reason_message').notNull().default(''),
    totalTargets: integer('total_targets').notNull().default(0),
    taggedCount: integer('tagged_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    batchSize: integer('batch_size').notNull().default(5),
    batchDelayMs: integer('batch_delay_ms').notNull().default(1500),
    cursorIndex: integer('cursor_index').notNull().default(0),
    targetSnapshot: jsonb('target_snapshot').$type<
      Array<{ telegramUserId: string; username: string | null; firstName: string }>
    >(),
    lastError: text('last_error'),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_tag_tasks_group_status').on(table.groupId, table.status),
    index('idx_tag_tasks_status_started').on(table.status, table.startedAt),
  ]
);

// 39b. Detailed Per-Task Event & Failed Mention Logs for Member Tag Center
export const tagTaskLogs = pgTable(
  'tag_task_logs',
  {
    id: serial('id').primaryKey(),
    taskId: integer('task_id')
      .references(() => tagTasks.id, { onDelete: 'cascade' })
      .notNull(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    level: text('level').notNull().default('info'), // 'info' | 'warn' | 'error'
    event: text('event').notNull(), // 'started' | 'batch_sent' | 'batch_failed' | 'flood_wait' | 'paused' | 'resumed' | 'stopped' | 'cancelled' | 'completed' | 'failed'
    message: text('message').notNull(),
    details: jsonb('details'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_tag_task_logs_task_created').on(table.taskId, table.createdAt),
    index('idx_tag_task_logs_group_created').on(table.groupId, table.createdAt),
  ]
);

// 40. Per-Group Member Tag Opt-Out Registry (/tagoptout, /tagoptin)
export const tagOptOuts = pgTable(
  'tag_opt_outs',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    optedOutAt: timestamp('opted_out_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('uq_tag_opt_outs_group_user').on(table.groupId, table.telegramUserId)]
);

// 41. Per-Group Custom Keyword Auto-Reply Filters (/filter, /filters)
export const groupFilters = pgTable(
  'group_filters',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    keyword: text('keyword').notNull(),
    responseText: text('response_text').notNull(),
    createdByTelegramId: text('created_by_telegram_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('uq_group_filters_group_keyword').on(table.groupId, table.keyword)]
);

// 42. KRISH AI Chat — Persistent User Conversation Sessions
export const aiChatSessions = pgTable(
  'ai_chat_sessions',
  {
    id: serial('id').primaryKey(),
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull().default('New Conversation'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ai_chat_sessions_user_updated').on(table.userUid, table.updatedAt),
  ]
);

// 43. KRISH AI Chat — Persistent Conversation Messages
export const aiChatMessages = pgTable(
  'ai_chat_messages',
  {
    id: serial('id').primaryKey(),
    sessionId: integer('session_id')
      .references(() => aiChatSessions.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull(), // 'user' | 'model'
    content: text('content').notNull(),
    model: text('model').notNull().default('gemini-4-hydrogen'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ai_chat_messages_session_created').on(table.sessionId, table.createdAt),
  ]
);

// Drizzle Relations
export const profilesRelations = relations(profiles, ({ one, many }) => ({
  registeredGroups: many(groups),
  registeredChannels: many(channels),
  broadcastJobs: many(broadcastJobs),
  notifications: many(notifications),
  connectedBots: many(connectedBots),
  permissions: one(userPermissions, {
    fields: [profiles.uid],
    references: [userPermissions.userUid],
  }),
}));

export const groupsRelations = relations(groups, ({ one, many }) => ({
  registeredBy: one(profiles, {
    fields: [groups.registeredByUid],
    references: [profiles.uid],
  }),
  settings: one(groupSettings, {
    fields: [groups.id],
    references: [groupSettings.groupId],
  }),
  activityEvents: many(activityEvents),
  dailyScores: many(dailyScores),
  weeklyScores: many(weeklyScores),
  monthlyScores: many(monthlyScores),
  rankingSnapshots: many(rankingSnapshots),
  reports: many(groupReports),
  achievements: many(achievements),
  botLinks: many(botGroups),
}));

export const channelsRelations = relations(channels, ({ one, many }) => ({
  registeredBy: one(profiles, {
    fields: [channels.registeredByUid],
    references: [profiles.uid],
  }),
  botLinks: many(botChannels),
}));

export const broadcastJobsRelations = relations(broadcastJobs, ({ one, many }) => ({
  createdBy: one(profiles, {
    fields: [broadcastJobs.createdByUid],
    references: [profiles.uid],
  }),
  recipients: many(broadcastRecipients),
  logs: many(broadcastLogs),
}));

export const broadcastRecipientsRelations = relations(broadcastRecipients, ({ one, many }) => ({
  job: one(broadcastJobs, {
    fields: [broadcastRecipients.jobId],
    references: [broadcastJobs.id],
  }),
  logs: many(broadcastLogs),
}));

export const broadcastLogsRelations = relations(broadcastLogs, ({ one }) => ({
  job: one(broadcastJobs, {
    fields: [broadcastLogs.jobId],
    references: [broadcastJobs.id],
  }),
  recipient: one(broadcastRecipients, {
    fields: [broadcastLogs.recipientId],
    references: [broadcastRecipients.id],
  }),
}));

export const activityEventsRelations = relations(activityEvents, ({ one }) => ({
  group: one(groups, {
    fields: [activityEvents.groupId],
    references: [groups.id],
  }),
}));

export const dailyScoresRelations = relations(dailyScores, ({ one }) => ({
  group: one(groups, {
    fields: [dailyScores.groupId],
    references: [groups.id],
  }),
}));

export const weeklyScoresRelations = relations(weeklyScores, ({ one }) => ({
  group: one(groups, {
    fields: [weeklyScores.groupId],
    references: [groups.id],
  }),
}));

export const monthlyScoresRelations = relations(monthlyScores, ({ one }) => ({
  group: one(groups, {
    fields: [monthlyScores.groupId],
    references: [groups.id],
  }),
}));

export const rankingSnapshotsRelations = relations(rankingSnapshots, ({ one }) => ({
  group: one(groups, {
    fields: [rankingSnapshots.groupId],
    references: [groups.id],
  }),
}));

export const groupSettingsRelations = relations(groupSettings, ({ one }) => ({
  group: one(groups, {
    fields: [groupSettings.groupId],
    references: [groups.id],
  }),
}));

export const groupReportsRelations = relations(groupReports, ({ one }) => ({
  group: one(groups, {
    fields: [groupReports.groupId],
    references: [groups.id],
  }),
}));

export const achievementsRelations = relations(achievements, ({ one }) => ({
  group: one(groups, {
    fields: [achievements.groupId],
    references: [groups.id],
  }),
}));

export const notificationsRelations = relations(notifications, ({ one }) => ({
  user: one(profiles, {
    fields: [notifications.userUid],
    references: [profiles.uid],
  }),
}));

export const userPermissionsRelations = relations(userPermissions, ({ one }) => ({
  user: one(profiles, {
    fields: [userPermissions.userUid],
    references: [profiles.uid],
  }),
}));

export const connectedBotsRelations = relations(connectedBots, ({ one, many }) => ({
  owner: one(profiles, {
    fields: [connectedBots.ownerUid],
    references: [profiles.uid],
  }),
  settings: one(botSettings, {
    fields: [connectedBots.id],
    references: [botSettings.botId],
  }),
  owners: many(botOwners),
  groups: many(botGroups),
  channels: many(botChannels),
  logs: many(botLogs),
  users: many(botUsers),
}));

export const botSettingsRelations = relations(botSettings, ({ one }) => ({
  bot: one(connectedBots, {
    fields: [botSettings.botId],
    references: [connectedBots.id],
  }),
}));

export const botOwnersRelations = relations(botOwners, ({ one }) => ({
  bot: one(connectedBots, {
    fields: [botOwners.botId],
    references: [connectedBots.id],
  }),
  user: one(profiles, {
    fields: [botOwners.userUid],
    references: [profiles.uid],
  }),
}));

export const botGroupsRelations = relations(botGroups, ({ one }) => ({
  bot: one(connectedBots, {
    fields: [botGroups.botId],
    references: [connectedBots.id],
  }),
  group: one(groups, {
    fields: [botGroups.groupId],
    references: [groups.id],
  }),
}));

export const botChannelsRelations = relations(botChannels, ({ one }) => ({
  bot: one(connectedBots, {
    fields: [botChannels.botId],
    references: [connectedBots.id],
  }),
  channel: one(channels, {
    fields: [botChannels.channelId],
    references: [channels.id],
  }),
}));

export const botLogsRelations = relations(botLogs, ({ one }) => ({
  bot: one(connectedBots, {
    fields: [botLogs.botId],
    references: [connectedBots.id],
  }),
}));

export const botUsersRelations = relations(botUsers, ({ one }) => ({
  bot: one(connectedBots, {
    fields: [botUsers.botId],
    references: [connectedBots.id],
  }),
}));

// ============================================================
// ARENA GAMING & RANKING EXPANSION TABLES (v5.0)
// ============================================================

export const arenaProfiles = pgTable(
  'arena_profiles',
  {
    id: serial('id').primaryKey(),
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    arenaTier: text('arena_tier').notNull().default('Bronze'), // 'Bronze' | 'Silver' | 'Gold' | 'Platinum' | 'Diamond' | 'Legend'
    xp: integer('xp').notNull().default(250),
    seasonPoints: integer('season_points').notNull().default(120),
    streak: integer('streak').notNull().default(3),
    bestStreak: integer('best_streak').notNull().default(7),
    equippedBadge: text('equipped_badge').notNull().default('🔥 First Spark'),
    equippedTheme: text('equipped_theme').notNull().default('Dark Obsidian'),
    lastActiveDate: text('last_active_date'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_arena_profiles_xp').on(table.xp), index('idx_arena_profiles_tier').on(table.arenaTier)]
);

export const arenaMissions = pgTable(
  'arena_missions',
  {
    id: serial('id').primaryKey(),
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    missionKey: text('mission_key').notNull(), // 'daily_spark' | 'streak_keeper' | 'weekly_grinder' | 'community_explorer' | 'weekly_chest'
    periodKey: text('period_key').notNull(), // '2026-11-30' or '2026-W48'
    progress: integer('progress').notNull().default(0),
    target: integer('target').notNull().default(10),
    completed: boolean('completed').notNull().default(false),
    claimed: boolean('claimed').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('uq_arena_missions_user_key_period').on(table.userUid, table.missionKey, table.periodKey)]
);

export const arenaAchievements = pgTable(
  'arena_achievements',
  {
    id: serial('id').primaryKey(),
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    achievementKey: text('achievement_key').notNull(), // 'first_spark', 'chatterbox', 'legend_voice', 'seven_day_flame', 'unstoppable_month', etc.
    progress: integer('progress').notNull().default(0),
    target: integer('target').notNull().default(100),
    unlockedAt: timestamp('unlocked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('uq_arena_achievements_user_key').on(table.userUid, table.achievementKey)]
);

export const arenaShopPurchases = pgTable(
  'arena_shop_purchases',
  {
    id: serial('id').primaryKey(),
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    itemKey: text('item_key').notNull(),
    itemType: text('item_type').notNull().default('badge'), // 'badge' | 'theme'
    costXp: integer('cost_xp').notNull().default(0),
    purchasedAt: timestamp('purchased_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('uq_arena_shop_user_item').on(table.userUid, table.itemKey)]
);

export const arenaXpLedger = pgTable(
  'arena_xp_ledger',
  {
    id: serial('id').primaryKey(),
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    amount: integer('amount').notNull(), // positive for earned, negative for spent
    source: text('source').notNull(), // 'mission_claim' | 'message_xp' | 'game_reward' | 'shop_purchase' | 'referral_bonus'
    description: text('description').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_arena_xp_ledger_user').on(table.userUid, table.createdAt)]
);

export const arenaReferrals = pgTable(
  'arena_referrals',
  {
    id: serial('id').primaryKey(),
    referrerUid: text('referrer_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    refereeUid: text('referee_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    rewardClaimed: boolean('reward_claimed').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_arena_referrals_referrer').on(table.referrerUid)]
);

export const gameSessions = pgTable(
  'game_sessions',
  {
    id: serial('id').primaryKey(),
    sessionId: text('session_id').notNull().unique(),
    chatId: text('chat_id').notNull(),
    gameTitle: text('game_title').notNull(),
    creatorId: text('creator_id').notNull(),
    creatorName: text('creator_name').notNull(),
    playersJson: text('players_json').notNull().default('[]'),
    scoresJson: text('scores_json').notNull().default('{}'),
    status: text('status').notNull().default('waiting'), // 'waiting' | 'active' | 'ended'
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_game_sessions_chat').on(table.chatId, table.status)]
);

export const minesUserStats = pgTable(
  'mines_user_stats',
  {
    userId: integer('user_id').primaryKey(),
    played: integer('played').notNull().default(0),
    won: integer('won').notNull().default(0),
    bombsHit: integer('bombs_hit').notNull().default(0),
    bestScore: integer('best_score').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_mines_best_score').on(table.bestScore, table.won)]
);

export const blockedGroups = pgTable(
  'blocked_groups',
  {
    id: serial('id').primaryKey(),
    telegramChatId: text('telegram_chat_id').notNull().unique(),
    groupTitle: text('group_title'),
    reason: text('reason'),
    blockedByUserId: text('blocked_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_blocked_groups_chat').on(table.telegramChatId)]
);

export const groupRemovalAudits = pgTable(
  'group_removal_audits',
  {
    id: serial('id').primaryKey(),
    telegramChatId: text('telegram_chat_id').notNull(),
    groupTitle: text('group_title'),
    boardMessageId: integer('board_message_id'),
    action: text('action').notNull(), // 'removed' | 'blocked' | 'unblocked' | 'restored' | 'detected_removal'
    actorId: text('actor_id'),
    actorName: text('actor_name'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_group_removal_audits_chat').on(table.telegramChatId, table.createdAt)]
);

// ============================================================
// PRO TELEGRAM COMMANDS TABLES (User Rankings, Game Points, Gifts, Hangman)
// ============================================================

export const groupUserStats = pgTable(
  'group_user_stats',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    firstName: text('first_name').notNull().default('Member'),
    lastName: text('last_name'),
    rankingPoints: integer('ranking_points').notNull().default(0),
    gamePoints: integer('game_points').notNull().default(0),
    gamesPlayed: integer('games_played').notNull().default(0),
    gamesWon: integer('games_won').notNull().default(0),
    gamesLost: integer('games_lost').notNull().default(0),
    messagesCount: integer('messages_count').notNull().default(0),
    lastActiveAt: timestamp('last_active_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_group_user_stats_group_user').on(table.groupId, table.telegramUserId),
    index('idx_group_user_stats_group_rank').on(table.groupId, table.rankingPoints),
    index('idx_group_user_stats_group_game').on(table.groupId, table.gamePoints),
    index('idx_group_user_stats_tg_user').on(table.telegramUserId),
  ]
);

export const userGifts = pgTable(
  'user_gifts',
  {
    id: serial('id').primaryKey(),
    telegramUserId: text('telegram_user_id').notNull(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    giftKey: text('gift_key').notNull(),
    giftName: text('gift_name').notNull(),
    giftEmoji: text('gift_emoji').notNull().default('🎁'),
    quantity: integer('quantity').notNull().default(1),
    source: text('source').notNull().default('milestone'),
    awardedAt: timestamp('awarded_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_user_gifts_user_key').on(table.telegramUserId, table.giftKey),
    index('idx_user_gifts_user').on(table.telegramUserId),
  ]
);

export const hangmanSessions = pgTable(
  'hangman_sessions',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    word: text('word').notNull(),
    category: text('category').notNull().default('General'),
    hint: text('hint').notNull().default(''),
    guessedLetters: jsonb('guessed_letters').$type<string[]>().notNull().default([]),
    wrongGuesses: integer('wrong_guesses').notNull().default(0),
    maxWrong: integer('max_wrong').notNull().default(6),
    status: text('status').notNull().default('active'), // 'active' | 'won' | 'lost' | 'stopped'
    startedByTelegramId: text('started_by_telegram_id').notNull(),
    startedByName: text('started_by_name').notNull().default('Admin'),
    winnerTelegramId: text('winner_telegram_id'),
    winnerName: text('winner_name'),
    rewardPoints: integer('reward_points').notNull().default(25),
    rewardGranted: boolean('reward_granted').notNull().default(false),
    boardMessageId: integer('board_message_id'),
    participantsJson: jsonb('participants_json')
      .$type<
        Array<{
          userId: string;
          name: string;
          username?: string | null;
          correctGuesses: number;
          wrongGuesses: number;
        }>
      >()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_hangman_sessions_chat_status').on(table.telegramChatId, table.status),
    index('idx_hangman_sessions_group_status').on(table.groupId, table.status),
  ]
);

// ============================================================
// ULTIMATE ALL-IN-ONE BOT PERSISTENT TABLES (v5.0)
// ============================================================

export const tgUserProfiles = pgTable(
  'tg_user_profiles',
  {
    id: serial('id').primaryKey(),
    telegramUserId: text('telegram_user_id').notNull().unique(),
    username: text('username'),
    firstName: text('first_name').notNull().default('Player'),
    lastName: text('last_name'),
    coins: integer('coins').notNull().default(100),
    xp: integer('xp').notNull().default(0),
    level: integer('level').notNull().default(1),
    repPoints: integer('rep_points').notNull().default(0),
    karmaPoints: integer('karma_points').notNull().default(0),
    streakDays: integer('streak_days').notNull().default(0),
    bestStreak: integer('best_streak').notNull().default(0),
    lastDailyDate: text('last_daily_date'),
    lastWeeklyKey: text('last_weekly_key'),
    lastWorkAt: timestamp('last_work_at', { withTimezone: true }),
    lastBegAt: timestamp('last_beg_at', { withTimezone: true }),
    lastRepAt: timestamp('last_rep_at', { withTimezone: true }),
    bio: text('bio'),
    nickname: text('nickname'),
    birthday: text('birthday'),
    isVip: boolean('is_vip').notNull().default(false),
    vipTier: text('vip_tier').notNull().default('Standard'),
    vipExpiresAt: timestamp('vip_expires_at', { withTimezone: true }),
    afkReason: text('afk_reason'),
    afkSince: timestamp('afk_since', { withTimezone: true }),
    referredByTelegramId: text('referred_by_telegram_id'),
    referralCount: integer('referral_count').notNull().default(0),
    inventoryJson: jsonb('inventory_json')
      .$type<Array<{ itemKey: string; name: string; emoji: string; qty: number; price: number }>>()
      .notNull()
      .default([]),
    badgesJson: jsonb('badges_json').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_tg_user_profiles_coins').on(table.coins),
    index('idx_tg_user_profiles_xp').on(table.xp),
    index('idx_tg_user_profiles_streak').on(table.streakDays),
    index('idx_tg_user_profiles_vip').on(table.isVip),
    index('idx_tg_user_profiles_referrals').on(table.referralCount),
  ]
);

export const tgEconomyTransactions = pgTable(
  'tg_economy_transactions',
  {
    id: serial('id').primaryKey(),
    txKey: text('tx_key').notNull().unique(),
    fromTelegramId: text('from_telegram_id'),
    toTelegramId: text('to_telegram_id').notNull(),
    amount: integer('amount').notNull(),
    txType: text('tx_type').notNull(),
    description: text('description').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_tg_econ_tx_to').on(table.toTelegramId, table.createdAt),
    index('idx_tg_econ_tx_from').on(table.fromTelegramId, table.createdAt),
  ]
);

export const tgCoupons = pgTable(
  'tg_coupons',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull().unique(),
    rewardCoins: integer('reward_coins').notNull().default(250),
    rewardXp: integer('reward_xp').notNull().default(50),
    maxUses: integer('max_uses').notNull().default(50),
    usedCount: integer('used_count').notNull().default(0),
    redeemedByJson: jsonb('redeemed_by_json').$type<string[]>().notNull().default([]),
    createdByTelegramId: text('created_by_telegram_id').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_tg_coupons_active').on(table.isActive)]
);

export const tgPlayableGames = pgTable(
  'tg_playable_games',
  {
    id: serial('id').primaryKey(),
    chatId: text('chat_id').notNull(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    gameType: text('game_type').notNull(),
    ownerTelegramId: text('owner_telegram_id').notNull(),
    ownerName: text('owner_name').notNull().default('Player'),
    opponentTelegramId: text('opponent_telegram_id'),
    opponentName: text('opponent_name'),
    boardMessageId: integer('board_message_id'),
    status: text('status').notNull().default('active'),
    score: integer('score').notNull().default(0),
    rewardCoins: integer('reward_coins').notNull().default(50),
    rewardXp: integer('reward_xp').notNull().default(25),
    stateJson: jsonb('state_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_tg_playable_games_chat_status').on(table.chatId, table.status),
    index('idx_tg_playable_games_owner').on(table.ownerTelegramId, table.status),
  ]
);

export const tgGroupSocial = pgTable(
  'tg_group_social',
  {
    id: serial('id').primaryKey(),
    recordType: text('record_type').notNull(),
    chatId: text('chat_id').notNull(),
    userAId: text('user_a_id').notNull(),
    userAName: text('user_a_name').notNull(),
    userBId: text('user_b_id').notNull(),
    userBName: text('user_b_name').notNull(),
    score: integer('score').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_tg_group_social_pair').on(table.recordType, table.chatId, table.userAId, table.userBId),
    index('idx_tg_group_social_chat_type').on(table.chatId, table.recordType, table.score),
  ]
);

export const tgGroupEvents = pgTable(
  'tg_group_events',
  {
    id: serial('id').primaryKey(),
    chatId: text('chat_id').notNull(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    eventType: text('event_type').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    creatorTelegramId: text('creator_telegram_id').notNull(),
    creatorName: text('creator_name').notNull().default('Admin'),
    status: text('status').notNull().default('active'),
    optionsJson: jsonb('options_json').$type<string[]>().notNull().default([]),
    participantsJson: jsonb('participants_json')
      .$type<Array<{ userId: string; name: string; optionIndex?: number; joinedAt: string }>>()
      .notNull()
      .default([]),
    winnerJson: jsonb('winner_json').$type<{ userId: string; name: string; announcedAt: string } | null>(),
    boardMessageId: integer('board_message_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_tg_group_events_chat_type').on(table.chatId, table.eventType, table.status),
  ]
);

export const tgScheduledTasks = pgTable(
  'tg_scheduled_tasks',
  {
    id: serial('id').primaryKey(),
    chatId: text('chat_id').notNull(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    taskType: text('task_type').notNull(),
    creatorTelegramId: text('creator_telegram_id').notNull(),
    creatorName: text('creator_name').notNull().default('User'),
    messageText: text('message_text').notNull(),
    runAt: timestamp('run_at', { withTimezone: true }).notNull(),
    intervalMinutes: integer('interval_minutes'),
    status: text('status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_tg_scheduled_tasks_due').on(table.status, table.runAt),
    index('idx_tg_scheduled_tasks_chat').on(table.chatId, table.status),
  ]
);

export const tgGroupSecurityConfig = pgTable(
  'tg_group_security_config',
  {
    id: serial('id').primaryKey(),
    chatId: text('chat_id').notNull().unique(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    antiBot: boolean('anti_bot').notNull().default(false),
    antiRaid: boolean('anti_raid').notNull().default(false),
    antiForward: boolean('anti_forward').notNull().default(false),
    antiChannel: boolean('anti_channel').notNull().default(false),
    antiFake: boolean('anti_fake').notNull().default(false),
    captchaEnabled: boolean('captcha_enabled').notNull().default(false),
    slowmodeSeconds: integer('slowmode_seconds').notNull().default(0),
    blacklistWordsJson: jsonb('blacklist_words_json').$type<string[]>().notNull().default([]),
    whitelistDomainsJson: jsonb('whitelist_domains_json').$type<string[]>().notNull().default([]),
    autoResponsesJson: jsonb('auto_responses_json')
      .$type<Array<{ trigger: string; reply: string }>>()
      .notNull()
      .default([]),
    language: text('language').notNull().default('en'),
    theme: text('theme').notNull().default('Black & Gold'),
    rankStyle: text('rank_style').notNull().default('Luxury Card'),
    commandPrefix: text('command_prefix').notNull().default('/'),
    greetingText: text('greeting_text').notNull().default('Welcome to the group, {user}!'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_tg_group_security_group').on(table.groupId)]
);

export const groupApprovals = pgTable(
  'group_approvals',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    firstName: text('first_name').notNull().default('Member'),
    isApproved: boolean('is_approved').notNull().default(false),
    approvedByUserId: text('approved_by_user_id'),
    approvedByUsername: text('approved_by_username'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_group_approvals_group_user').on(table.groupId, table.telegramUserId),
    index('idx_group_approvals_group_status').on(table.groupId, table.isApproved),
    index('idx_group_approvals_chat_user').on(table.telegramChatId, table.telegramUserId),
  ]
);

export const tgSeasons = pgTable(
  'tg_seasons',
  {
    id: serial('id').primaryKey(),
    seasonNumber: integer('season_number').notNull().unique(),
    title: text('title').notNull(),
    status: text('status').notNull().default('active'),
    startedByTelegramId: text('started_by_telegram_id'),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    hallOfFameJson: jsonb('hall_of_fame_json')
      .$type<Array<{ rank: number; groupTitle: string; telegramChatId: string; score: number }>>()
      .notNull()
      .default([]),
  },
  (table) => [index('idx_tg_seasons_status').on(table.status)]
);

export const groupBans = pgTable(
  'group_bans',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }).notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    firstName: text('first_name').notNull().default('Member'),
    bannedByUserId: text('banned_by_user_id'),
    reason: text('reason').notNull().default('Violation'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_group_bans_group_user').on(table.groupId, table.telegramUserId),
    index('idx_group_bans_chat').on(table.telegramChatId),
  ]
);

export const groupMutes = pgTable(
  'group_mutes',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }).notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    firstName: text('first_name').notNull().default('Member'),
    mutedByUserId: text('muted_by_user_id'),
    reason: text('reason').notNull().default('Muted by admin'),
    untilTimestamp: timestamp('until_timestamp', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_group_mutes_group_user').on(table.groupId, table.telegramUserId),
    index('idx_group_mutes_chat').on(table.telegramChatId),
  ]
);

export const groupLogConfig = pgTable(
  'group_log_config',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }).notNull(),
    telegramChatId: text('telegram_chat_id').notNull().unique(),
    logChatId: text('log_chat_id').notNull(),
    isEnabled: boolean('is_enabled').notNull().default(true),
    categoriesJson: jsonb('categories_json').$type<string[]>().notNull().default(['bans', 'mutes', 'kicks', 'approvals', 'reports', 'filters']),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_group_log_config_chat').on(table.telegramChatId)]
);

// ============================================================
// ALL FREE PERMISSION SYSTEM TABLES (Single Per-Group Toggle)
// ============================================================

export const groupFreePermissions = pgTable(
  'group_free_permissions',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    firstName: text('first_name').notNull().default('Member'),
    lastName: text('last_name'),
    grantedByTelegramId: text('granted_by_telegram_id'),
    grantedByUid: text('granted_by_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    grantedByName: text('granted_by_name').notNull().default('Group Admin'),
    isActive: boolean('is_active').notNull().default(true),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_group_free_permissions_group_user').on(table.groupId, table.telegramUserId),
    index('idx_group_free_permissions_group_active').on(table.groupId, table.isActive),
    index('idx_group_free_permissions_chat_user').on(table.telegramChatId, table.telegramUserId),
  ]
);

export const groupFreeLogs = pgTable(
  'group_free_logs',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    targetName: text('target_name').notNull().default('Member'),
    targetUsername: text('target_username'),
    action: text('action').notNull(), // 'grant' | 'revoke'
    actorTelegramId: text('actor_telegram_id'),
    actorUid: text('actor_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    actorName: text('actor_name').notNull().default('Group Admin'),
    source: text('source').notNull().default('telegram'), // 'telegram' | 'dashboard'
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_group_free_logs_group_created').on(table.groupId, table.createdAt),
  ]
);

// ============================================================
// NEON PRO UPGRADE TABLES (Video Center, Stickers, Auto-Delete, Stars)
// ============================================================

export const videoItems = pgTable(
  'video_items',
  {
    id: serial('id').primaryKey(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    category: text('category').notNull().default('General'),
    sourceType: text('source_type').notNull().default('upload'), // 'upload' | 'url' | 'telegram'
    storageKey: text('storage_key'),
    externalUrl: text('external_url'),
    telegramFileId: text('telegram_file_id'),
    thumbnailUrl: text('thumbnail_url'),
    mimeType: text('mime_type').notNull().default('video/mp4'),
    fileSizeBytes: integer('file_size_bytes').notNull().default(0),
    durationSeconds: integer('duration_seconds').notNull().default(0),
    visibility: text('visibility').notNull().default('public'), // 'public' | 'private'
    ownerUid: text('owner_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    ownerTelegramId: text('owner_telegram_id'),
    playCount: integer('play_count').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_video_items_active').on(table.isActive, table.createdAt),
    index('idx_video_items_owner').on(table.ownerUid),
  ]
);

export const videoQueueItems = pgTable(
  'video_queue_items',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    videoId: integer('video_id').references(() => videoItems.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    sourceType: text('source_type').notNull().default('upload'),
    sourceRef: text('source_ref').notNull(),
    durationSeconds: integer('duration_seconds').notNull().default(0),
    position: integer('position').notNull().default(0),
    requestedByTelegramId: text('requested_by_telegram_id'),
    requestedByName: text('requested_by_name'),
    status: text('status').notNull().default('queued'), // 'playing' | 'queued' | 'played' | 'stopped'
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_video_queue_group_status').on(table.groupId, table.status, table.position),
  ]
);

export const stickerPacks = pgTable(
  'sticker_packs',
  {
    id: serial('id').primaryKey(),
    packName: text('pack_name').notNull().unique(),
    packTitle: text('pack_title').notNull(),
    packType: text('pack_type').notNull().default('static'), // 'static' | 'animated' | 'video'
    ownerTelegramId: text('owner_telegram_id').notNull(),
    ownerUid: text('owner_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    botUsername: text('bot_username').notNull(),
    stickerCount: integer('sticker_count').notNull().default(0),
    clonedFromPack: text('cloned_from_pack'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_sticker_packs_owner_tg').on(table.ownerTelegramId),
    index('idx_sticker_packs_owner_uid').on(table.ownerUid),
  ]
);

export const autoDeleteRules = pgTable(
  'auto_delete_rules',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    telegramChatId: text('telegram_chat_id').notNull().unique(),
    enabled: boolean('enabled').notNull().default(false),
    delaySeconds: integer('delay_seconds').notNull().default(300),
    deleteCommands: boolean('delete_commands').notNull().default(true),
    deleteBotReplies: boolean('delete_bot_replies').notNull().default(true),
    deleteMedia: boolean('delete_media').notNull().default(false),
    updatedByUid: text('updated_by_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    updatedByTelegramId: text('updated_by_telegram_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_auto_delete_rules_enabled').on(table.enabled)]
);

export const autoDeleteQueue = pgTable(
  'auto_delete_queue',
  {
    id: serial('id').primaryKey(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramMessageId: integer('telegram_message_id').notNull(),
    botId: integer('bot_id').references(() => connectedBots.id, { onDelete: 'cascade' }),
    deleteAfter: timestamp('delete_after', { withTimezone: true }).notNull(),
    status: text('status').notNull().default('pending'), // 'pending' | 'deleted' | 'failed'
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_auto_delete_queue_due').on(table.status, table.deleteAfter),
    index('idx_auto_delete_queue_chat').on(table.telegramChatId, table.status),
  ]
);

export const telegramStarsPayments = pgTable(
  'telegram_stars_payments',
  {
    id: serial('id').primaryKey(),
    invoicePayload: text('invoice_payload').notNull().unique(),
    telegramUserId: text('telegram_user_id'),
    telegramUsername: text('telegram_username'),
    userUid: text('user_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    chatId: text('chat_id').notNull(),
    starsAmount: integer('stars_amount').notNull(),
    currency: text('currency').notNull().default('XTR'),
    title: text('title').notNull(),
    status: text('status').notNull().default('pending'), // 'pending' | 'paid' | 'failed' | 'refunded'
    telegramPaymentChargeId: text('telegram_payment_charge_id'),
    providerPaymentChargeId: text('provider_payment_charge_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_stars_payments_status').on(table.status, table.createdAt),
    index('idx_stars_payments_user').on(table.telegramUserId),
  ]
);

export const whispers = pgTable(
  'whispers',
  {
    id: serial('id').primaryKey(),
    whisperToken: text('whisper_token').notNull().unique(),
    senderTelegramId: text('sender_telegram_id').notNull(),
    senderName: text('sender_name').notNull(),
    recipientQuery: text('recipient_query').notNull(),
    recipientTelegramId: text('recipient_telegram_id'),
    content: text('content').notNull(),
    status: text('status').notNull().default('pending'), // 'pending' | 'delivered' | 'opened' | 'cancelled'
    readNotifications: boolean('read_notifications').notNull().default(true),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_whispers_sender').on(table.senderTelegramId, table.status),
    index('idx_whispers_recipient').on(table.recipientTelegramId, table.status),
    index('idx_whispers_token').on(table.whisperToken),
  ]
);

export const userPreferences = pgTable(
  'user_preferences',
  {
    id: serial('id').primaryKey(),
    telegramUserId: text('telegram_user_id').notNull().unique(),
    readNotifications: boolean('read_notifications').notNull().default(true),
    language: text('language').notNull().default('en'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_user_preferences_tg').on(table.telegramUserId)]
);

// ============================================================
// KRISH GROUP RANKING PRO — MESSAGE CONTROL CENTER & AUTO MODERATION
// ============================================================

export const retainedMessages = pgTable(
  'retained_messages',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramMessageId: bigint('telegram_message_id', { mode: 'number' }).notNull(),
    senderTelegramId: text('sender_telegram_id'),
    senderUsername: text('sender_username'),
    senderName: text('sender_name').notNull().default(''),
    senderIsAdmin: boolean('sender_is_admin').notNull().default(false),
    sentByBot: boolean('sent_by_bot').notNull().default(false),
    messageType: text('message_type').notNull().default('text'), // 'text' | 'photo' | 'video' | 'document' | 'sticker' | 'service' | 'other'
    textContent: text('text_content').notNull().default(''),
    hasLink: boolean('has_link').notNull().default(false),
    isEdited: boolean('is_edited').notNull().default(false),
    editCount: integer('edit_count').notNull().default(0),
    isService: boolean('is_service').notNull().default(false),
    isDeleted: boolean('is_deleted').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_retained_chat_msg').on(table.telegramChatId, table.telegramMessageId),
    index('idx_retained_chat_created').on(table.telegramChatId, table.createdAt),
    index('idx_retained_group_created').on(table.groupId, table.createdAt),
  ]
);

export const groupMessagePolicies = pgTable(
  'group_message_policies',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    telegramChatId: text('telegram_chat_id').notNull().unique(),
    cleanService: boolean('clean_service').notNull().default(false),
    cleanEdited: boolean('clean_edited').notNull().default(false),
    cleanLinks: boolean('clean_links').notNull().default(false),
    cleanBio: boolean('clean_bio').notNull().default(false),
    protectAdmins: boolean('protect_admins').notNull().default(true),
    antiSpamEnabled: boolean('anti_spam_enabled').notNull().default(true),
    antiLinkEnabled: boolean('anti_link_enabled').notNull().default(false),
    antiFloodEnabled: boolean('anti_flood_enabled').notNull().default(false),
    badwordAction: text('badword_action').notNull().default('delete'), // 'delete' | 'warn' | 'mute'
    messagesLocked: boolean('messages_locked').notNull().default(false),
    slowModeSeconds: integer('slow_mode_seconds').notNull().default(0),
    autoCleanEnabled: boolean('auto_clean_enabled').notNull().default(false),
    updatedByUid: text('updated_by_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    updatedByTelegramId: text('updated_by_telegram_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_group_msg_policies_chat').on(table.telegramChatId)]
);

export const groupKeywords = pgTable(
  'group_keywords',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    kind: text('kind').notNull().default('keyword'), // 'keyword' | 'autoresp' | 'badword'
    triggerText: text('trigger_text').notNull(),
    responseText: text('response_text').notNull().default(''),
    action: text('action').notNull().default('reply'), // 'reply' | 'delete' | 'warn' | 'mute'
    matchCount: integer('match_count').notNull().default(0),
    createdByTelegramId: text('created_by_telegram_id'),
    createdByUid: text('created_by_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_group_keywords_group_kind_trigger').on(
      table.groupId,
      table.kind,
      table.triggerText
    ),
    index('idx_group_keywords_chat_kind').on(table.telegramChatId, table.kind),
  ]
);

export const moderationLogs = pgTable(
  'moderation_logs',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    action: text('action').notNull(),
    targetTelegramId: text('target_telegram_id'),
    targetName: text('target_name').notNull().default(''),
    actorTelegramId: text('actor_telegram_id'),
    actorName: text('actor_name').notNull().default('System'),
    reason: text('reason').notNull().default(''),
    telegramMessageId: bigint('telegram_message_id', { mode: 'number' }),
    details: jsonb('details').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_moderation_logs_chat_created').on(table.telegramChatId, table.createdAt),
    index('idx_moderation_logs_group_created').on(table.groupId, table.createdAt),
  ]
);

// ============================================================
// KRISH SECURITY SYSTEM — COMMAND ANTI-FLOOD PROTECTION
// ============================================================

export const groupFloodConfigs = pgTable(
  'group_flood_configs',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    telegramChatId: text('telegram_chat_id').notNull().unique(),
    groupTitle: text('group_title').notNull().default(''),
    enabled: boolean('enabled').notNull().default(true),
    maxCommands: integer('max_commands').notNull().default(5),
    windowSeconds: integer('window_seconds').notNull().default(10),
    blockMinutes: integer('block_minutes').notNull().default(20),
    exemptAdmins: boolean('exempt_admins').notNull().default(true),
    updatedByTelegramId: text('updated_by_telegram_id'),
    updatedByName: text('updated_by_name'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_group_flood_configs_group').on(table.groupId),
    index('idx_group_flood_configs_enabled').on(table.enabled),
  ]
);

export const commandFloodWindows = pgTable(
  'command_flood_windows',
  {
    id: serial('id').primaryKey(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    attemptTimestamps: jsonb('attempt_timestamps').$type<number[]>().notNull().default([]),
    lastCommand: text('last_command').notNull().default(''),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_cmd_flood_window_chat_user').on(table.telegramChatId, table.telegramUserId),
    index('idx_cmd_flood_window_updated').on(table.updatedAt),
  ]
);

export const commandFloodBlocks = pgTable(
  'command_flood_blocks',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    groupName: text('group_name').notNull().default('Unknown Group'),
    telegramUserId: text('telegram_user_id').notNull(),
    fullName: text('full_name').notNull().default('Unknown User'),
    username: text('username'),
    triggeredCommand: text('triggered_command').notNull(),
    attemptCount: integer('attempt_count').notNull(),
    reason: text('reason').notNull().default('Command Flooding'),
    status: text('status').notNull().default('BLOCKED'), // 'BLOCKED' | 'EXPIRED' | 'UNBLOCKED' | 'CLEARED'
    blockDurationMinutes: integer('block_duration_minutes').notNull().default(20),
    violatedAt: timestamp('violated_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    unblockedByTelegramId: text('unblocked_by_telegram_id'),
    unblockedAt: timestamp('unblocked_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_cmd_flood_blocks_active').on(
      table.telegramChatId,
      table.telegramUserId,
      table.status,
      table.expiresAt
    ),
    index('idx_cmd_flood_blocks_chat_violated').on(table.telegramChatId, table.violatedAt),
    index('idx_cmd_flood_blocks_status_exp').on(table.status, table.expiresAt),
  ]
);

export const commandFloodEvents = pgTable(
  'command_flood_events',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    groupName: text('group_name').notNull().default('Unknown Group'),
    telegramUserId: text('telegram_user_id').notNull(),
    fullName: text('full_name').notNull().default('Unknown User'),
    username: text('username'),
    triggeredCommand: text('triggered_command').notNull(),
    attemptCount: integer('attempt_count').notNull(),
    reason: text('reason').notNull().default('Command Flooding'),
    blockDurationMinutes: integer('block_duration_minutes').notNull().default(20),
    violatedAt: timestamp('violated_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    alertMessageId: integer('alert_message_id'),
  },
  (table) => [
    index('idx_cmd_flood_events_chat_violated').on(table.telegramChatId, table.violatedAt),
    index('idx_cmd_flood_events_user_violated').on(table.telegramUserId, table.violatedAt),
  ]
);

export const commandActivityLogs = pgTable('command_activity_logs', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
  telegramChatId: text('telegram_chat_id').notNull(),
  telegramUserId: text('telegram_user_id').notNull(),
  username: text('username'),
  command: text('command').notNull(),
  category: text('category').notNull().default('general'),
  source: text('source').notNull().default('telegram'),
  status: text('status').notNull().default('ok'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const groupEventLogs = pgTable('group_event_logs', {
  id: serial('id').primaryKey(),
  groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
  telegramChatId: text('telegram_chat_id').notNull(),
  groupTitle: text('group_title').notNull().default(''),
  eventType: text('event_type').notNull(),
  actorTelegramId: text('actor_telegram_id'),
  actorName: text('actor_name').notNull().default('System'),
  summary: text('summary').notNull().default(''),
  detailsJson: jsonb('details_json').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const picWorkEdits = pgTable('pic_work_edits', {
  id: serial('id').primaryKey(),
  ownerKey: text('owner_key').notNull(),
  actorUid: text('actor_uid'),
  telegramUserId: text('telegram_user_id'),
  tool: text('tool').notNull(),
  studioSection: text('studio_section').notNull().default('studio'),
  source: text('source').notNull().default('web'),
  originalFormat: text('original_format').notNull().default('png'),
  originalWidth: integer('original_width').notNull().default(0),
  originalHeight: integer('original_height').notNull().default(0),
  originalBytes: integer('original_bytes').notNull().default(0),
  outputFormat: text('output_format').notNull().default('png'),
  outputWidth: integer('output_width').notNull().default(0),
  outputHeight: integer('output_height').notNull().default(0),
  outputBytes: integer('output_bytes').notNull().default(0),
  summary: text('summary').notNull().default(''),
  paramsJson: jsonb('params_json').$type<Record<string, unknown>>(),
  previewDataUrl: text('preview_data_url'),
  aiAssisted: boolean('ai_assisted').notNull().default(false),
  durationMs: integer('duration_ms').notNull().default(0),
  isPrivate: boolean('is_private').notNull().default(false),
  isDeleted: boolean('is_deleted').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const picWorkSavedProjects = pgTable('pic_work_saved_projects', {
  id: serial('id').primaryKey(),
  ownerKey: text('owner_key').notNull(),
  actorUid: text('actor_uid'),
  telegramUserId: text('telegram_user_id'),
  title: text('title').notNull(),
  studioSection: text('studio_section').notNull().default('studio'),
  tool: text('tool').notNull(),
  settingsJson: jsonb('settings_json').$type<Record<string, unknown>>(),
  thumbnailDataUrl: text('thumbnail_data_url'),
  outputMimeType: text('output_mime_type').notNull().default('image/png'),
  width: integer('width').notNull().default(0),
  height: integer('height').notNull().default(0),
  isPrivate: boolean('is_private').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const picWorkUsageStats = pgTable('pic_work_usage_stats', {
  id: serial('id').primaryKey(),
  ownerKey: text('owner_key').notNull(),
  dateKey: text('date_key').notNull(),
  dailyCount: integer('daily_count').notNull().default(0),
  dailyBytesProcessed: bigint('daily_bytes_processed', { mode: 'number' }).notNull().default(0),
  totalCount: integer('total_count').notNull().default(0),
  lastTool: text('last_tool'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const voiceInviteAuditLogs = pgTable('voice_invite_audit_logs', {
  id: serial('id').primaryKey(),
  telegramChatId: text('telegram_chat_id').notNull(),
  groupTitle: text('group_title').notNull().default(''),
  action: text('action').notNull(),
  actorId: text('actor_id'),
  actorName: text('actor_name').notNull().default(''),
  detailsJson: jsonb('details_json').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const voiceInviteEvents = pgTable('voice_invite_events', {
  id: serial('id').primaryKey(),
  dedupKey: text('dedup_key').notNull().unique(),
  eventType: text('event_type').notNull().default('voice_chat_invite'),
  eventSource: text('event_source').notNull().default('webhook'),
  verificationStatus: text('verification_status').notNull().default('verified'),
  groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
  telegramChatId: text('telegram_chat_id').notNull(),
  groupTitle: text('group_title').notNull().default(''),
  telegramUpdateId: bigint('telegram_update_id', { mode: 'number' }),
  telegramMessageId: bigint('telegram_message_id', { mode: 'number' }),
  inviterId: text('inviter_id').notNull().default('Not Available'),
  inviterFirstName: text('inviter_first_name'),
  inviterLastName: text('inviter_last_name'),
  inviterUsername: text('inviter_username'),
  inviterDisplayName: text('inviter_display_name').notNull().default('Unknown'),
  inviteeId: text('invitee_id').notNull().default('Not Available'),
  inviteeFirstName: text('invitee_first_name'),
  inviteeLastName: text('invitee_last_name'),
  inviteeUsername: text('invitee_username'),
  inviteeDisplayName: text('invitee_display_name').notNull().default('Unknown'),
  isVerifiedInvite: boolean('is_verified_invite').notNull().default(true),
  eventDate: text('event_date').notNull(),
  eventWeek: text('event_week').notNull(),
  eventMonth: text('event_month').notNull(),
  notificationSent: boolean('notification_sent').notNull().default(false),
  notificationMessageId: bigint('notification_message_id', { mode: 'number' }),
  metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>(),
  eventTimestamp: timestamp('event_timestamp', { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const voiceInviteSettings = pgTable('voice_invite_settings', {
  id: serial('id').primaryKey(),
  scopeKey: text('scope_key').notNull().unique(),
  groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
  groupTitle: text('group_title').notNull().default(''),
  trackingEnabled: boolean('tracking_enabled').notNull().default(true),
  notificationsEnabled: boolean('notifications_enabled').notNull().default(true),
  logLifecycleEvents: boolean('log_lifecycle_events').notNull().default(true),
  notifyTargetChatId: text('notify_target_chat_id'),
  retentionDays: integer('retention_days').notNull().default(90),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const voiceInviteStats = pgTable(
  'voice_invite_stats',
  {
    id: serial('id').primaryKey(),
    scope: text('scope').notNull().default('group'),
    periodType: text('period_type').notNull().default('all'),
    periodKey: text('period_key').notNull().default('all'),
    telegramChatId: text('telegram_chat_id').notNull(),
    groupTitle: text('group_title').notNull().default(''),
    telegramUserId: text('telegram_user_id').notNull(),
    firstName: text('first_name'),
    lastName: text('last_name'),
    username: text('username'),
    displayName: text('display_name').notNull().default(''),
    inviteCount: integer('invite_count').notNull().default(0),
    verifiedInviteCount: integer('verified_invite_count').notNull().default(0),
    lastInvitedAt: timestamp('last_invited_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_voice_invite_stats_scope_period_chat_user').on(
      table.scope,
      table.periodType,
      table.periodKey,
      table.telegramChatId,
      table.telegramUserId
    ),
  ]
);

export const voiceChatSessions = pgTable('voice_chat_sessions', {
  id: serial('id').primaryKey(),
  telegramChatId: text('telegram_chat_id').notNull().unique(),
  groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
  groupTitle: text('group_title').notNull().default(''),
  status: text('status').notNull().default('active'),
  scheduledFor: timestamp('scheduled_for', { withTimezone: true }),
  startedAt: timestamp('started_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  durationSeconds: integer('duration_seconds'),
  startedByUserId: text('started_by_user_id'),
  startedByName: text('started_by_name'),
  inviteCountDuringSession: integer('invite_count_during_session').notNull().default(0),
  lastEventSource: text('last_event_source'),
  metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// ============================================================
// Group Link Management, Invite Tracking & Referral System
// ============================================================

export const groupLinks = pgTable(
  'group_links',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    groupTitle: text('group_title').notNull().default(''),
    inviteLink: text('invite_link').notNull(),
    linkHash: text('link_hash').notNull(),
    name: text('name').notNull().default(''),
    creatorTelegramId: text('creator_telegram_id').notNull().default(''),
    creatorUsername: text('creator_username'),
    creatorName: text('creator_name').notNull().default('Admin'),
    isPrimary: boolean('is_primary').notNull().default(false),
    isCustom: boolean('is_custom').notNull().default(false),
    isPrivate: boolean('is_private').notNull().default(false),
    createsJoinRequest: boolean('creates_join_request').notNull().default(false),
    expireDate: timestamp('expire_date', { withTimezone: true }),
    memberLimit: integer('member_limit').notNull().default(0),
    usageCount: integer('usage_count').notNull().default(0),
    pendingJoinRequestCount: integer('pending_join_request_count').notNull().default(0),
    status: text('status').notNull().default('active'), // 'active' | 'revoked' | 'expired'
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: text('revoked_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('group_links_chat_hash_uniq').on(table.telegramChatId, table.linkHash),
    index('group_links_chat_status_idx').on(table.telegramChatId, table.status),
  ]
);

export const inviteTracking = pgTable(
  'invite_tracking',
  {
    id: serial('id').primaryKey(),
    dedupKey: text('dedup_key').notNull().unique(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    groupTitle: text('group_title').notNull().default(''),
    inviteLinkId: integer('invite_link_id').references(() => groupLinks.id, { onDelete: 'set null' }),
    inviteLink: text('invite_link').notNull(),
    linkHash: text('link_hash').notNull(),
    linkName: text('link_name').notNull().default(''),
    inviterTelegramId: text('inviter_telegram_id').notNull().default(''),
    inviterUsername: text('inviter_username'),
    inviterName: text('inviter_name').notNull().default(''),
    invitedUserId: text('invited_user_id').notNull(),
    invitedUsername: text('invited_username'),
    invitedName: text('invited_name').notNull().default(''),
    eventType: text('event_type').notNull().default('invite_join'), // 'invite_join' | 'join_request'
    isDuplicateOrSpam: boolean('is_duplicate_or_spam').notNull().default(false),
    spamReason: text('spam_reason'),
    pointsAwarded: integer('points_awarded').notNull().default(0),
    eventDate: text('event_date').notNull(),
    eventWeek: text('event_week').notNull(),
    eventMonth: text('event_month').notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('invite_tracking_chat_user_idx').on(table.telegramChatId, table.invitedUserId),
    index('invite_tracking_inviter_idx').on(table.telegramChatId, table.inviterTelegramId),
    index('invite_tracking_date_idx').on(table.telegramChatId, table.eventDate),
  ]
);

export const inviteStatistics = pgTable(
  'invite_statistics',
  {
    id: serial('id').primaryKey(),
    scope: text('scope').notNull().default('group'), // 'group' | 'link' | 'inviter'
    periodType: text('period_type').notNull(), // 'daily' | 'weekly' | 'monthly' | 'all_time'
    periodKey: text('period_key').notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    linkHash: text('link_hash').notNull().default(''),
    telegramUserId: text('telegram_user_id').notNull().default(''),
    totalInvites: integer('total_invites').notNull().default(0),
    uniqueInvites: integer('unique_invites').notNull().default(0),
    spamBlockedCount: integer('spam_blocked_count').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('invite_statistics_scope_uniq').on(
      table.scope,
      table.periodType,
      table.periodKey,
      table.telegramChatId,
      table.linkHash,
      table.telegramUserId
    ),
  ]
);

export const referralPoints = pgTable(
  'referral_points',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    groupTitle: text('group_title').notNull().default(''),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    displayName: text('display_name').notNull().default(''),
    points: integer('points').notNull().default(0),
    validInvites: integer('valid_invites').notNull().default(0),
    dailyInvites: integer('daily_invites').notNull().default(0),
    weeklyInvites: integer('weekly_invites').notNull().default(0),
    monthlyInvites: integer('monthly_invites').notNull().default(0),
    dailyKey: text('daily_key').notNull().default(''),
    weeklyKey: text('weekly_key').notNull().default(''),
    monthlyKey: text('monthly_key').notNull().default(''),
    rejoinBlockedCount: integer('rejoin_blocked_count').notNull().default(0),
    lastInviteAt: timestamp('last_invite_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('referral_points_chat_user_uniq').on(table.telegramChatId, table.telegramUserId),
    index('referral_points_board_idx').on(table.telegramChatId, table.points),
  ]
);

export const linkActivityLogs = pgTable(
  'link_activity_logs',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    groupTitle: text('group_title').notNull().default(''),
    action: text('action').notNull(),
    actorTelegramId: text('actor_telegram_id'),
    actorName: text('actor_name').notNull().default(''),
    targetLink: text('target_link'),
    detailsJson: jsonb('details_json').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('link_activity_logs_chat_created_idx').on(table.telegramChatId, table.createdAt),
  ]
);

// ============================================================
// ULTIMATE PREMIUM GROUP BOT UPGRADE – 2026 (Strictly Additive)
// ============================================================

export const groupChallenges = pgTable(
  'group_challenges',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    groupTitle: text('group_title').notNull().default('Telegram Group'),
    challengeType: text('challenge_type').notNull().default('daily'), // 'daily' | 'weekly' | 'custom'
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    targetMetric: text('target_metric').notNull().default('messages'), // 'messages' | 'games' | 'manual'
    targetCount: integer('target_count').notNull().default(10),
    rewardPoints: integer('reward_points').notNull().default(100),
    status: text('status').notNull().default('active'), // 'active' | 'ended'
    createdByTelegramId: text('created_by_telegram_id').notNull(),
    createdByName: text('created_by_name').notNull().default('Admin'),
    winnerUserId: text('winner_user_id'),
    winnerName: text('winner_name'),
    boardMessageId: integer('board_message_id'),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_group_challenges_chat_status').on(table.telegramChatId, table.status, table.startedAt),
    index('idx_group_challenges_type_status').on(table.challengeType, table.status),
  ]
);

export const challengeParticipants = pgTable(
  'challenge_participants',
  {
    id: serial('id').primaryKey(),
    challengeId: integer('challenge_id')
      .references(() => groupChallenges.id, { onDelete: 'cascade' })
      .notNull(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    firstName: text('first_name').notNull().default('Member'),
    progress: integer('progress').notNull().default(0),
    score: integer('score').notNull().default(0),
    completed: boolean('completed').notNull().default(false),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_challenge_participants_challenge_user').on(table.challengeId, table.telegramUserId),
    index('idx_challenge_participants_score').on(table.challengeId, table.score),
  ]
);

export const challengeScores = pgTable(
  'challenge_scores',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    firstName: text('first_name').notNull().default('Member'),
    totalScore: integer('total_score').notNull().default(0),
    completedCount: integer('completed_count').notNull().default(0),
    challengesWon: integer('challenges_won').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_challenge_scores_chat_user').on(table.telegramChatId, table.telegramUserId),
    index('idx_challenge_scores_board').on(table.telegramChatId, table.totalScore),
  ]
);

export const dailyRewardClaims = pgTable(
  'daily_reward_claims',
  {
    id: serial('id').primaryKey(),
    telegramUserId: text('telegram_user_id').notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    claimDate: text('claim_date').notNull(), // 'YYYY-MM-DD' UTC
    streakDay: integer('streak_day').notNull().default(1),
    pointsEarned: integer('points_earned').notNull().default(50),
    bonusPoints: integer('bonus_points').notNull().default(0),
    claimType: text('claim_type').notNull().default('daily'), // 'daily' | 'weekly' | 'achievement'
    claimedAt: timestamp('claimed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_daily_reward_claims_user_date_type').on(
      table.telegramUserId,
      table.claimDate,
      table.claimType
    ),
    index('idx_daily_reward_claims_user_time').on(table.telegramUserId, table.claimedAt),
  ]
);

export const rewardBalances = pgTable(
  'reward_balances',
  {
    id: serial('id').primaryKey(),
    telegramUserId: text('telegram_user_id').notNull().unique(),
    username: text('username'),
    firstName: text('first_name').notNull().default('Member'),
    rewardPoints: integer('reward_points').notNull().default(0),
    currentStreak: integer('current_streak').notNull().default(0),
    bestStreak: integer('best_streak').notNull().default(0),
    totalClaims: integer('total_claims').notNull().default(0),
    lastClaimDate: text('last_claim_date'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_reward_balances_points').on(table.rewardPoints),
    index('idx_reward_balances_streak').on(table.currentStreak),
  ]
);

export const userAchievements = pgTable(
  'user_achievements',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    firstName: text('first_name').notNull().default('Member'),
    badgeKey: text('badge_key').notNull(),
    badgeTitle: text('badge_title').notNull(),
    badgeIcon: text('badge_icon').notNull().default('🏅'),
    unlockedAt: timestamp('unlocked_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_user_achievements_chat_user_badge').on(
      table.telegramChatId,
      table.telegramUserId,
      table.badgeKey
    ),
    index('idx_user_achievements_user').on(table.telegramUserId, table.unlockedAt),
    index('idx_user_achievements_chat').on(table.telegramChatId, table.unlockedAt),
  ]
);

export const groupNotes = pgTable(
  'group_notes',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    noteKey: text('note_key').notNull(),
    content: text('content').notNull(),
    createdByTelegramId: text('created_by_telegram_id').notNull(),
    createdByName: text('created_by_name').notNull().default('Admin'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_group_notes_chat_key').on(table.telegramChatId, table.noteKey),
    index('idx_group_notes_chat').on(table.telegramChatId),
  ]
);

// ============================================================
// KRISH PHOTO STUDIO PRO — Additive Isolated Tables
// ============================================================

export const photoStudioSessions = pgTable(
  'photo_studio_sessions',
  {
    id: serial('id').primaryKey(),
    ownerKey: text('owner_key').notNull().unique(),
    telegramUserId: text('telegram_user_id'),
    actorUid: text('actor_uid'),
    query: text('query').notNull().default(''),
    category: text('category').notNull().default('all'),
    provider: text('provider').notNull().default('all'),
    page: integer('page').notNull().default(1),
    totalPages: integer('total_pages').notNull().default(1),
    currentIndex: integer('current_index').notNull().default(0),
    activeChatId: text('active_chat_id'),
    activeMessageId: bigint('active_message_id', { mode: 'number' }),
    itemsJson: jsonb('items_json')
      .$type<
        Array<{
          id: string;
          provider: string;
          title: string;
          photographer: string;
          photographerUrl: string | null;
          imageUrl: string;
          thumbUrl: string;
          sourcePageUrl: string;
          width: number;
          height: number;
          category: string;
        }>
      >()
      .notNull()
      .default([]),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_photo_studio_sessions_tg').on(table.telegramUserId),
    index('idx_photo_studio_sessions_uid').on(table.actorUid),
  ]
);

export const photoFavorites = pgTable(
  'photo_favorites',
  {
    id: serial('id').primaryKey(),
    ownerKey: text('owner_key').notNull(),
    telegramUserId: text('telegram_user_id'),
    actorUid: text('actor_uid'),
    photoId: text('photo_id').notNull(),
    provider: text('provider').notNull(),
    title: text('title').notNull().default('Untitled Photo'),
    photographer: text('photographer').notNull().default('Unknown Creator'),
    imageUrl: text('image_url').notNull(),
    thumbUrl: text('thumb_url').notNull(),
    sourcePageUrl: text('source_page_url').notNull(),
    category: text('category').notNull().default('all'),
    width: integer('width').notNull().default(0),
    height: integer('height').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_photo_favorites_owner_photo').on(table.ownerKey, table.photoId),
    index('idx_photo_favorites_owner_created').on(table.ownerKey, table.createdAt),
  ]
);

export const photoSearchHistory = pgTable(
  'photo_search_history',
  {
    id: serial('id').primaryKey(),
    ownerKey: text('owner_key').notNull(),
    telegramUserId: text('telegram_user_id'),
    actorUid: text('actor_uid'),
    query: text('query').notNull(),
    category: text('category').notNull().default('all'),
    provider: text('provider').notNull().default('all'),
    resultCount: integer('result_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_photo_search_history_owner').on(table.ownerKey, table.createdAt),
  ]
);

export const groupPhotoConfigs = pgTable(
  'group_photo_configs',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    telegramChatId: text('telegram_chat_id').notNull().unique(),
    welcomePhotoFileId: text('welcome_photo_file_id'),
    welcomePhotoCaption: text('welcome_photo_caption'),
    logoFileId: text('logo_file_id'),
    historyJson: jsonb('history_json')
      .$type<
        Array<{
          id: string;
          kind: 'welcome_photo' | 'group_logo' | 'studio_post';
          fileId: string;
          caption: string;
          updatedBy: string;
          updatedAt: string;
        }>
      >()
      .notNull()
      .default([]),
    updatedByTelegramId: text('updated_by_telegram_id'),
    updatedByUid: text('updated_by_uid'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_group_photo_configs_group').on(table.groupId)]
);

export const photoStudioAdminSettings = pgTable('photo_studio_admin_settings', {
  id: serial('id').primaryKey(),
  configKey: text('config_key').notNull().unique(),
  defaultProvider: text('default_provider').notNull().default('auto'),
  safeSearchOnly: boolean('safe_search_only').notNull().default(true),
  defaultWatermarkText: text('default_watermark_text').notNull().default('© KRISH GROUP RANKING PRO'),
  rateLimitPerMinute: integer('rate_limit_per_minute').notNull().default(24),
  maxFileSizeMb: integer('max_file_size_mb').notNull().default(12),
  updatedByUid: text('updated_by_uid'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// ============================================================
// ADVANCED AI INFORMATION & USAGE TELEMETRY LOGS (REAL REQUESTS ONLY)
// ============================================================

export const aiUsageLogs = pgTable(
  'ai_usage_logs',
  {
    id: serial('id').primaryKey(),
    provider: text('provider').notNull().default('google_genai'),
    model: text('model').notNull(),
    channel: text('channel').notNull().default('telegram'), // 'telegram' | 'web' | 'ai_studio' | 'arena_recap' | 'health_probe' | 'pic_work' | 'translate'
    feature: text('feature').notNull().default('chat'),
    status: text('status').notNull().default('success'), // 'success' | 'failed' | 'timeout' | 'quota_exhausted'
    latencyMs: integer('latency_ms').notNull().default(0),
    promptTokens: integer('prompt_tokens'),
    candidatesTokens: integer('candidates_tokens'),
    totalTokens: integer('total_tokens'),
    actorUid: text('actor_uid'),
    telegramUserId: text('telegram_user_id'),
    telegramChatId: text('telegram_chat_id'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ai_usage_logs_created').on(table.createdAt),
    index('idx_ai_usage_logs_status_created').on(table.status, table.createdAt),
    index('idx_ai_usage_logs_model_created').on(table.model, table.createdAt),
    index('idx_ai_usage_logs_channel_created').on(table.channel, table.createdAt),
  ]
);

// ============================================================
// SECRET NUMBER GUESSING EVENT SYSTEM (ADDITIVE TABLES)
// ============================================================

export const secretNumberEvents = pgTable(
  'secret_number_events',
  {
    id: serial('id').primaryKey(),
    eventCode: text('event_code').notNull().unique(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    groupTitle: text('group_title').notNull().default('Telegram Group'),
    secretNumber: integer('secret_number').notNull(),
    prizeCoins: integer('prize_coins').notNull().default(1500),
    xpReward: integer('xp_reward').notNull().default(150),
    minNumber: integer('min_number').notNull().default(100),
    maxNumber: integer('max_number').notNull().default(500),
    durationMinutes: integer('duration_minutes').notNull().default(60),
    allowDuplicateGuesses: boolean('allow_duplicate_guesses').notNull().default(false),
    status: text('status').notNull().default('active'),
    startedByUserId: text('started_by_user_id').notNull(),
    startedByName: text('started_by_name').notNull().default('Admin'),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    winnerTelegramId: text('winner_telegram_id'),
    winnerUsername: text('winner_username'),
    winnerName: text('winner_name'),
    rewardTxKey: text('reward_tx_key'),
    timezone: text('timezone').notNull().default('UTC'),
    totalGuesses: integer('total_guesses').notNull().default(0),
  },
  (table) => [
    index('idx_secret_events_chat_status').on(table.telegramChatId, table.status, table.expiresAt),
    index('idx_secret_events_status_expires').on(table.status, table.expiresAt),
    index('idx_secret_events_winner').on(table.winnerTelegramId, table.status),
  ]
);

export const secretNumberGuesses = pgTable(
  'secret_number_guesses',
  {
    id: serial('id').primaryKey(),
    eventId: integer('event_id')
      .references(() => secretNumberEvents.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    firstName: text('first_name').notNull().default('Player'),
    guessValue: integer('guess_value').notNull(),
    isCorrect: boolean('is_correct').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_secret_guesses_event_user').on(table.eventId, table.telegramUserId, table.guessValue),
  ]
);

// ============================================================
// ULTIMATE ARENA, DAILY DROPS, AI RECAPS & STUDIO 2.0 (ADDITIVE)
// ============================================================

export const dailyDropSnapshots = pgTable(
  'daily_drop_snapshots',
  {
    id: serial('id').primaryKey(),
    snapshotDate: text('snapshot_date').notNull(),
    scopeKey: text('scope_key').notNull(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    totalMessages: integer('total_messages').notNull().default(0),
    activeMembers: integer('active_members').notNull().default(0),
    topMemberName: text('top_member_name'),
    topMemberCount: integer('top_member_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_daily_drop_date_scope').on(table.snapshotDate, table.scopeKey),
  ]
);

export const groupAiRecaps = pgTable(
  'group_ai_recaps',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'cascade' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    recapType: text('recap_type').notNull().default('recap'),
    persona: text('persona').notNull().default('analyst'),
    messageCount: integer('message_count').notNull().default(0),
    summaryText: text('summary_text').notNull(),
    modelUsed: text('model_used'),
    requestedByUserId: text('requested_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_group_ai_recaps_chat').on(table.telegramChatId, table.createdAt),
  ]
);

export const groupAiPersonas = pgTable('group_ai_personas', {
  telegramChatId: text('telegram_chat_id').primaryKey(),
  persona: text('persona').notNull().default('analyst'),
  updatedByUserId: text('updated_by_user_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const groupStudioGoals = pgTable(
  'group_studio_goals',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    goalType: text('goal_type').notNull().default('daily_messages'),
    targetValue: integer('target_value').notNull().default(500),
    autoScale: boolean('auto_scale').notNull().default(true),
    updatedByUserId: text('updated_by_user_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_group_studio_goals_group_type').on(table.groupId, table.goalType),
  ]
);

export const userArenaRewardsState = pgTable('user_arena_rewards_state', {
  telegramUserId: text('telegram_user_id').primaryKey(),
  streakFreezes: integer('streak_freezes').notNull().default(1),
  lastDailyMissionDate: text('last_daily_mission_date'),
  lastWeeklyChestKey: text('last_weekly_chest_key'),
  lastStreakRescueDate: text('last_streak_rescue_date'),
  exploredGroupIds: text('explored_group_ids').notNull().default('[]'),
  referralCode: text('referral_code'),
  referredByUserId: text('referred_by_user_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const groupAiPools = pgTable('group_ai_pools', {
  groupId: integer('group_id')
    .primaryKey()
    .references(() => groups.id, { onDelete: 'cascade' }),
  telegramChatId: text('telegram_chat_id').notNull(),
  poolCoins: integer('pool_coins').notNull().default(0),
  contributorsCount: integer('contributors_count').notNull().default(0),
  spotlightUntil: timestamp('spotlight_until', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// ============================================================
// KRISH QUOTELY PRO — QUOTES, VOTES, SETTINGS & MESSAGE BUFFER
// ============================================================

export const quotlyQuotes = pgTable(
  'quotly_quotes',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    chatTitle: text('chat_title'),
    originalMessageId: bigint('original_message_id', { mode: 'number' }),
    authorTelegramId: text('author_telegram_id'),
    authorName: text('author_name').notNull(),
    authorUsername: text('author_username'),
    requestedByTelegramId: text('requested_by_telegram_id').notNull(),
    quoteText: text('quote_text').notNull(),
    messageCount: integer('message_count').notNull().default(1),
    messagesJson: jsonb('messages_json')
      .$type<
        Array<{
          authorId?: string | null;
          authorName: string;
          authorUsername?: string | null;
          text: string;
          replyAuthor?: string | null;
          replySnippet?: string | null;
          mediaFileId?: string | null;
          mediaType?: string | null;
        }>
      >()
      .notNull()
      .default([]),
    themeColor: text('theme_color').notNull().default('#1b1429'),
    themeLabel: text('theme_label').notNull().default('Dark'),
    outputFormat: text('output_format').notNull().default('webp'),
    includeMedia: boolean('include_media').notNull().default(true),
    includeReply: boolean('include_reply').notNull().default(true),
    cropMedia: boolean('crop_media').notNull().default(false),
    mediaFileId: text('media_file_id'),
    mediaType: text('media_type'),
    stickerFileId: text('sticker_file_id'),
    language: text('language').notNull().default('en'),
    upvotes: integer('upvotes').notNull().default(0),
    downvotes: integer('downvotes').notNull().default(0),
    ratingScore: integer('rating_score').notNull().default(0),
    isDeleted: boolean('is_deleted').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_quotly_quotes_chat_created').on(table.telegramChatId, table.createdAt),
    index('idx_quotly_quotes_chat_rating').on(table.telegramChatId, table.ratingScore),
    index('idx_quotly_quotes_rating').on(table.ratingScore, table.upvotes),
    index('idx_quotly_quotes_author').on(table.authorTelegramId),
  ]
);

export const quotlyVotes = pgTable(
  'quotly_votes',
  {
    id: serial('id').primaryKey(),
    quoteId: integer('quote_id')
      .references(() => quotlyQuotes.id, { onDelete: 'cascade' })
      .notNull(),
    voterTelegramId: text('voter_telegram_id').notNull(),
    voteValue: integer('vote_value').notNull(), // 1 upvote, -1 downvote
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_quotly_votes_quote_voter').on(table.quoteId, table.voterTelegramId),
    index('idx_quotly_votes_voter').on(table.voterTelegramId),
  ]
);

export const quotlyGroupSettings = pgTable('quotly_group_settings', {
  telegramChatId: text('telegram_chat_id').primaryKey(),
  groupId: integer('group_id').references(() => groups.id, { onDelete: 'set null' }),
  quotesEnabled: boolean('quotes_enabled').notNull().default(true),
  defaultColor: text('default_color').notNull().default('dark'),
  mediaEnabled: boolean('media_enabled').notNull().default(true),
  cropByDefault: boolean('crop_by_default').notNull().default(false),
  privacyEnabled: boolean('privacy_enabled').notNull().default(false),
  ratingEnabled: boolean('rating_enabled').notNull().default(true),
  replyContextEnabled: boolean('reply_context_enabled').notNull().default(true),
  defaultFormat: text('default_format').notNull().default('webp'),
  language: text('language').notNull().default('en'),
  groupPackName: text('group_pack_name'),
  groupPackTitle: text('group_pack_title'),
  updatedByTelegramId: text('updated_by_telegram_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const quotlyUserPrefs = pgTable('quotly_user_prefs', {
  telegramUserId: text('telegram_user_id').primaryKey(),
  language: text('language').notNull().default('en'),
  personalPackName: text('personal_pack_name'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const quotlyMessageBuffer = pgTable(
  'quotly_message_buffer',
  {
    id: serial('id').primaryKey(),
    telegramChatId: text('telegram_chat_id').notNull(),
    telegramMessageId: bigint('telegram_message_id', { mode: 'number' }).notNull(),
    senderTelegramId: text('sender_telegram_id'),
    senderName: text('sender_name').notNull().default('Member'),
    senderUsername: text('sender_username'),
    textContent: text('text_content').notNull().default(''),
    replyAuthorName: text('reply_author_name'),
    replySnippet: text('reply_snippet'),
    mediaFileId: text('media_file_id'),
    mediaType: text('media_type'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_quotly_msg_buf_chat_msg').on(table.telegramChatId, table.telegramMessageId),
    index('idx_quotly_msg_buf_chat_msgid').on(table.telegramChatId, table.telegramMessageId),
  ]
);

// ============================================================
// KRISH 2FA VAULT PRO — ENCRYPTED TOTP KEYS, TRUSTED SHARES & WEB LOGIN
// ============================================================

export const totpVaultUsers = pgTable('totp_vault_users', {
  telegramUserId: text('telegram_user_id').primaryKey(),
  telegramUsername: text('telegram_username'),
  displayName: text('display_name').notNull().default('Member'),
  passwordHash: text('password_hash'),
  sessionVersion: integer('session_version').notNull().default(1),
  defaultPeriodSeconds: integer('default_period_seconds').notNull().default(30),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const totpVaultKeys = pgTable(
  'totp_vault_keys',
  {
    id: serial('id').primaryKey(),
    ownerTelegramId: text('owner_telegram_id').notNull(),
    issuer: text('issuer').notNull(),
    accountLabel: text('account_label').notNull().default(''),
    encryptedSecret: text('encrypted_secret').notNull(),
    digits: integer('digits').notNull().default(6),
    period: integer('period').notNull().default(30),
    algorithm: text('algorithm').notNull().default('SHA1'),
    category: text('category').notNull().default('Personal'),
    notes: text('notes').notNull().default(''),
    useCount: integer('use_count').notNull().default(0),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    isDeleted: boolean('is_deleted').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_totp_vault_keys_owner').on(table.ownerTelegramId, table.isDeleted),
    index('idx_totp_vault_keys_issuer').on(table.ownerTelegramId, table.issuer),
  ]
);

export const totpVaultShares = pgTable(
  'totp_vault_shares',
  {
    id: serial('id').primaryKey(),
    keyId: integer('key_id')
      .references(() => totpVaultKeys.id, { onDelete: 'cascade' })
      .notNull(),
    ownerTelegramId: text('owner_telegram_id').notNull(),
    sharedWithTelegramId: text('shared_with_telegram_id').notNull(),
    sharedWithUsername: text('shared_with_username'),
    permission: text('permission').notNull().default('otp_only'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_totp_vault_share_key_target').on(table.keyId, table.sharedWithTelegramId),
    index('idx_totp_vault_shares_recipient').on(table.sharedWithTelegramId, table.isActive),
  ]
);

export const totpVaultAuditLogs = pgTable(
  'totp_vault_audit_logs',
  {
    id: serial('id').primaryKey(),
    actorTelegramId: text('actor_telegram_id').notNull(),
    keyId: integer('key_id').references(() => totpVaultKeys.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    detail: text('detail').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_totp_vault_audit_actor').on(table.actorTelegramId, table.createdAt),
  ]
);

// ============================================================
// KRISH SECURITY PRO TABLES (Moderation, NightMode, Filters, ForceSub, Recurring, Captcha)
// ============================================================

export const groupSecurityProConfigs = pgTable(
  'group_security_pro_configs',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull().unique(),
    warnThreshold: integer('warn_threshold').notNull().default(3),
    warnAction: text('warn_action').notNull().default('mute'), // 'mute' | 'kick' | 'ban' | 'delete'
    warnMuteMinutes: integer('warn_mute_minutes').notNull().default(60),
    defaultMuteMinutes: integer('default_mute_minutes').notNull().default(60),
    protectAdmins: boolean('protect_admins').notNull().default(true),
    modLogNotifyAdmins: boolean('mod_log_notify_admins').notNull().default(true),
    floodResponse: text('flood_response').notNull().default('mute'), // 'delete' | 'warn' | 'mute' | 'kick'
    stickerSpamEnabled: boolean('sticker_spam_enabled').notNull().default(false),
    stickerSpamMax: integer('sticker_spam_max').notNull().default(5),
    stickerSpamWindowSeconds: integer('sticker_spam_window_seconds').notNull().default(10),
    stickerSpamAction: text('sticker_spam_action').notNull().default('delete'),
    nightModeEnabled: boolean('night_mode_enabled').notNull().default(false),
    nightModeStart: text('night_mode_start').notNull().default('23:00'),
    nightModeEnd: text('night_mode_end').notNull().default('07:00'),
    nightModeTimezone: text('night_mode_timezone').notNull().default('UTC'),
    nightModeMode: text('night_mode_mode').notNull().default('full_lock'), // 'full_lock' | 'media_lock'
    nightModeIsLockedNow: boolean('night_mode_is_locked_now').notNull().default(false),
    nightModeLastChangedAt: timestamp('night_mode_last_changed_at', { withTimezone: true }),
    bannedStickerSets: jsonb('banned_sticker_sets').$type<string[]>().notNull().default([]),
    blockAllCustomEmojis: boolean('block_all_custom_emojis').notNull().default(false),
    maxCustomEmojis: integer('max_custom_emojis').notNull().default(0), // 0 = unlimited
    bannedCustomEmojiSets: jsonb('banned_custom_emoji_sets').$type<string[]>().notNull().default([]),
    customEmojiAction: text('custom_emoji_action').notNull().default('delete'),
    shortNameFilterEnabled: boolean('short_name_filter_enabled').notNull().default(false),
    minNameLength: integer('min_name_length').notNull().default(2),
    shortNameAction: text('short_name_action').notNull().default('delete'),
    missingUsernameFilterEnabled: boolean('missing_username_filter_enabled').notNull().default(false),
    missingUsernameAction: text('missing_username_action').notNull().default('delete'),
    missingPhotoFilterEnabled: boolean('missing_photo_filter_enabled').notNull().default(false),
    missingPhotoAction: text('missing_photo_action').notNull().default('delete'),
    checkProfileOnJoin: boolean('check_profile_on_join').notNull().default(true),
    checkProfileOnMessage: boolean('check_profile_on_message').notNull().default(true),
    joinCaptchaEnabled: boolean('join_captcha_enabled').notNull().default(false),
    joinCaptchaMode: text('join_captcha_mode').notNull().default('button'),
    joinCaptchaTimeoutSeconds: integer('join_captcha_timeout_seconds').notNull().default(120),
    joinCaptchaFailAction: text('join_captcha_fail_action').notNull().default('kick'), // 'kick' | 'mute'
    forceSubEnabled: boolean('force_sub_enabled').notNull().default(false),
    forceSubDeleteMessage: boolean('force_sub_delete_message').notNull().default(true),
    forceSubMuteUnverified: boolean('force_sub_mute_unverified').notNull().default(false),
    forceSubExemptAdmins: boolean('force_sub_exempt_admins').notNull().default(true),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_secpro_cfg_group').on(table.groupId),
    index('idx_secpro_cfg_night').on(table.nightModeEnabled),
  ]
);

export const groupForceSubChannels = pgTable(
  'group_force_sub_channels',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    channelChatId: text('channel_chat_id').notNull(),
    channelUsername: text('channel_username'),
    channelTitle: text('channel_title').notNull().default('Channel'),
    inviteLink: text('invite_link'),
    isPrivate: boolean('is_private').notNull().default(false),
    addedByTelegramId: text('added_by_telegram_id').notNull().default('system'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_group_fsub_chat_channel').on(table.telegramChatId, table.channelChatId),
    index('idx_group_fsub_group').on(table.groupId),
  ]
);

export const groupRecurringMessages = pgTable(
  'group_recurring_messages',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    messageText: text('message_text').notNull(),
    buttonsJson: jsonb('buttons_json')
      .$type<Array<{ text: string; url: string }>>()
      .notNull()
      .default([]),
    scheduleMode: text('schedule_mode').notNull().default('interval'), // 'interval' | 'every_n_messages'
    intervalMinutes: integer('interval_minutes').notNull().default(60),
    everyNMessages: integer('every_n_messages').notNull().default(0),
    messagesSinceLast: integer('messages_since_last').notNull().default(0),
    pinMessage: boolean('pin_message').notNull().default(false),
    deletePrevious: boolean('delete_previous').notNull().default(false),
    lastSentMessageId: integer('last_sent_message_id'),
    isEnabled: boolean('is_enabled').notNull().default(true),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).defaultNow().notNull(),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
    createdByTelegramId: text('created_by_telegram_id').notNull().default('system'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_recurring_due').on(table.isEnabled, table.scheduleMode, table.nextRunAt),
    index('idx_recurring_chat').on(table.telegramChatId, table.isEnabled),
  ]
);

export const groupPendingCaptchas = pgTable(
  'group_pending_captchas',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id').notNull(),
    targetTelegramUserId: text('target_telegram_user_id').notNull(),
    targetName: text('target_name').notNull().default('Member'),
    promptMessageId: integer('prompt_message_id'),
    status: text('status').notNull().default('pending'), // 'pending' | 'verified' | 'timed_out'
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_pending_captcha_expiry').on(table.status, table.expiresAt),
    index('idx_pending_captcha_lookup').on(table.telegramChatId, table.targetTelegramUserId, table.status),
  ]
);

export * from './economy-repair-schema';
export * from './promo-schema';
export * from './fed-media-schema';
