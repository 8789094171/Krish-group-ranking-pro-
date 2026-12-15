import { pgTable, text, timestamp, integer, serial, bigint, uniqueIndex, index } from 'drizzle-orm/pg-core';

export const federations = pgTable('federations', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  ownerUserId: text('owner_user_id').notNull(),
  ownerName: text('owner_name'),
  description: text('description'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const federationMembers = pgTable(
  'federation_members',
  {
    id: serial('id').primaryKey(),
    federationId: integer('federation_id').notNull(),
    groupId: integer('group_id'),
    telegramChatId: text('telegram_chat_id').notNull(),
    groupTitle: text('group_title'),
    joinedByUserId: text('joined_by_user_id'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('fed_group_idx').on(table.federationId, table.telegramChatId),
    index('fed_chat_lookup_idx').on(table.telegramChatId),
  ]
);

export const federationAdmins = pgTable(
  'federation_admins',
  {
    id: serial('id').primaryKey(),
    federationId: integer('federation_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    displayName: text('display_name'),
    addedByUserId: text('added_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('fed_admin_idx').on(table.federationId, table.telegramUserId),
  ]
);

export const federationBans = pgTable(
  'federation_bans',
  {
    id: serial('id').primaryKey(),
    federationId: integer('federation_id').notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    targetName: text('target_name'),
    reason: text('reason'),
    bannedBy: text('banned_by'),
    bannedByName: text('banned_by_name'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('fed_user_idx').on(table.federationId, table.telegramUserId),
  ]
);

export const groupFiles = pgTable(
  'group_files',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id'),
    telegramChatId: text('telegram_chat_id').notNull(),
    title: text('title').notNull(),
    fileId: text('file_id').notNull(),
    fileType: text('file_type').default('document').notNull(), // movie | series | document | video | audio
    fileUniqueId: text('file_unique_id'),
    mimeType: text('mime_type'),
    fileSize: bigint('file_size', { mode: 'number' }),
    caption: text('caption'),
    uploadedBy: text('uploaded_by'),
    uploadedByName: text('uploaded_by_name'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('chat_file_search_idx').on(table.telegramChatId, table.fileType),
  ]
);
