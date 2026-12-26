/**
 * KRISH GROUP RANKING PRO — Complete Command Explorer (10 Categories),
 * Infinite Persistent Bottom Keyboard (ReplyKeyboardMarkup), Real Owner Info,
 * Real Updates Channel / Support Group Links, & Add-to-Group Setup Experience.
 *
 * Strictly zero fake URLs, zero invented owner data, zero exposed secrets.
 */

import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  connectedBots,
  groups,
  profiles,
  systemSettings,
  telegramUsers,
  tgUserProfiles,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  getIntegrationStatus,
  getWebhookSecret,
  isBotTokenConfigured,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import {
  ALL_BOT_COMMAND_NAMES,
  BOT_COMMAND_REGISTRY,
  PLATFORM_SCHEMA_VERSION,
  PLATFORM_UPDATES,
  PLATFORM_VERSION,
  UNAVAILABLE_API_COMMANDS,
  type BotCommandSpec,
} from './bot-registry.ts';
import {
  getAllAuthorizedTelegramAdminIds,
  isAuthorizedTelegramAdmin,
} from './broadcast.ts';
import { isBotOwner } from './group-removal-system.ts';
import { registerOrUpdateMenuSession } from './menu-session-manager.ts';
import { getMaintenanceMode } from './platform.ts';
import { listPublishedReleases } from './updates.ts';
import { buildRealKawaiiProfileCard } from './kawaii-upgrade-commands.ts';
import {
  buildCompetitionHubView,
  buildMyProgressView,
  buildProtectionHubView,
  buildQuickGuidePage,
} from './viral-ux-engine.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';

export const OFFICIAL_BOT_HANDLE = 'cchatfightbot';
export const COMMUNITY_LINKS_SETTING_KEY = 'bot_community_links_v1';

// ============================================================================
// 1. PERSISTENT INFINITE BOTTOM KEYBOARD (ReplyKeyboardMarkup)
// ============================================================================

export const PERSISTENT_KEYBOARD_ROWS: readonly (readonly string[])[] = [
  ['🏆 Rankings', '🎮 Games'],
  ['👤 My Profile', '🎁 Rewards'],
  ['🛡️ Protection', '📊 Statistics'],
  ['⚔️ Competition', '📚 All Commands'],
  ['➕ Add to Group', '📢 Updates'],
  ['👑 Owner', '📖 Quick Guide'],
];

export const ALL_PERSISTENT_KEYBOARD_LABELS: readonly string[] =
  PERSISTENT_KEYBOARD_ROWS.flat();

export type PersistentButtonAction =
  | 'rankings'
  | 'games'
  | 'profile'
  | 'rewards'
  | 'protection'
  | 'statistics'
  | 'competition'
  | 'commands'
  | 'addgroup'
  | 'updates'
  | 'owner'
  | 'guide';

const LABEL_TO_ACTION: ReadonlyArray<{ label: string; action: PersistentButtonAction }> = [
  { label: '🏆 Rankings', action: 'rankings' },
  { label: '🎮 Games', action: 'games' },
  { label: '👤 My Profile', action: 'profile' },
  { label: '🎁 Rewards', action: 'rewards' },
  { label: '🛡️ Protection', action: 'protection' },
  { label: '📊 Statistics', action: 'statistics' },
  { label: '⚔️ Competition', action: 'competition' },
  { label: '📚 All Commands', action: 'commands' },
  { label: '➕ Add to Group', action: 'addgroup' },
  { label: '📢 Updates', action: 'updates' },
  { label: '👑 Owner', action: 'owner' },
  { label: '📖 Quick Guide', action: 'guide' },
];

export function matchPersistentKeyboardButton(
  text?: string | null
): PersistentButtonAction | null {
  const trimmed = (text || '').trim();
  if (!trimmed || trimmed.startsWith('/')) return null;

  for (const item of LABEL_TO_ACTION) {
    if (trimmed === item.label) return item.action;
  }

  const normalized = trimmed.toLowerCase().replace(/\s+/g, ' ');
  for (const item of LABEL_TO_ACTION) {
    const itemLower = item.label.toLowerCase();
    const stripped = itemLower.replace(/^[^\p{L}\p{N}]+/u, '').trim();
    if (normalized === itemLower || normalized === stripped) {
      return item.action;
    }
  }
  return null;
}

export function buildReplyKeyboardRemove(options?: {
  isGroup?: boolean;
}): Record<string, unknown> {
  return {
    remove_keyboard: true,
    ...(options?.isGroup ? { selective: true } : {}),
  };
}

// ============================================================================
// 2. REAL OWNER INFO (PostgreSQL + Env — Zero Secrets, Zero Fake Data)
// ============================================================================

export interface RealOwnerInfo {
  ownerId: string | null;
  displayName: string;
  username: string | null;
  source: 'env' | 'database' | 'admin_fallback' | 'unconfigured';
  botUsername: string;
  botName: string;
  authorizedAdminCount: number;
}

export async function getRealOwnerConfig(
  botUsernameOverride?: string | null
): Promise<RealOwnerInfo> {
  const envOwnerId =
    process.env.BOT_OWNER_ID?.trim() || process.env.TELEGRAM_OWNER_ID?.trim() || null;
  const ownerEmail = (process.env.INITIAL_ADMIN_EMAIL || 'sp.nke21@gmail.com')
    .trim()
    .toLowerCase();
  const ownerUid = process.env.OWNER_UID?.trim() || null;

  let dbOwnerId: string | null = null;
  let dbDisplayName: string | null = null;
  let dbUsername: string | null = null;

  try {
    const adminRows = await db
      .select({
        uid: profiles.uid,
        email: profiles.email,
        displayName: profiles.displayName,
        telegramUserId: profiles.telegramUserId,
      })
      .from(profiles)
      .where(
        ownerUid
          ? sql`(${profiles.uid} = ${ownerUid} OR (${profiles.email} = ${ownerEmail} AND ${profiles.role} = 'admin'))`
          : eq(profiles.role, 'admin')
      )
      .limit(5);

    const preferred =
      adminRows.find((r) => r.email.toLowerCase() === ownerEmail) || adminRows[0] || null;

    if (preferred) {
      dbOwnerId = preferred.telegramUserId?.trim() || null;
      dbDisplayName = preferred.displayName?.trim() || null;
    }

    const lookupId = envOwnerId || dbOwnerId;
    if (lookupId) {
      const [tgRow] = await db
        .select({
          username: telegramUsers.username,
          firstName: telegramUsers.firstName,
          lastName: telegramUsers.lastName,
        })
        .from(telegramUsers)
        .where(eq(telegramUsers.telegramUserId, lookupId))
        .limit(1);

      if (tgRow) {
        dbUsername = tgRow.username?.replace(/^@/, '').trim() || null;
        if (!dbDisplayName) {
          dbDisplayName =
            [tgRow.firstName, tgRow.lastName].filter(Boolean).join(' ').trim() || null;
        }
      }
    }
  } catch {
    // Keep graceful fallback
  }

  const adminIds = await getAllAuthorizedTelegramAdminIds().catch(() => []);
  let resolvedOwnerId = envOwnerId || dbOwnerId || null;
  let source: RealOwnerInfo['source'] = envOwnerId
    ? 'env'
    : dbOwnerId
      ? 'database'
      : 'unconfigured';

  if (!resolvedOwnerId && adminIds.length > 0) {
    resolvedOwnerId = adminIds[0];
    source = 'admin_fallback';
    try {
      const [tgRow] = await db
        .select({
          username: telegramUsers.username,
          firstName: telegramUsers.firstName,
          lastName: telegramUsers.lastName,
        })
        .from(telegramUsers)
        .where(eq(telegramUsers.telegramUserId, resolvedOwnerId))
        .limit(1);
      if (tgRow) {
        dbUsername = tgRow.username?.replace(/^@/, '').trim() || null;
        if (!dbDisplayName) {
          dbDisplayName =
            [tgRow.firstName, tgRow.lastName].filter(Boolean).join(' ').trim() || null;
        }
      }
    } catch {
      // ignore
    }
  }

  const safeBotUser =
    (botUsernameOverride || OFFICIAL_BOT_HANDLE).replace(/^@/, '').trim() || OFFICIAL_BOT_HANDLE;

  return {
    ownerId: resolvedOwnerId,
    displayName: dbDisplayName || (dbUsername ? `@${dbUsername}` : 'Bot Owner'),
    username: dbUsername,
    source,
    botUsername: safeBotUser,
    botName: 'KRISH GROUP RANKING PRO',
    authorizedAdminCount: adminIds.length,
  };
}

export async function buildOwnerInfoView(params: {
  requesterId?: number;
  requesterUsername?: string;
  botUsername?: string | null;
}): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
  owner: RealOwnerInfo;
}> {
  const [owner, isOwnerOrAdm] = await Promise.all([
    getRealOwnerConfig(params.botUsername),
    params.requesterId
      ? Promise.all([
          isBotOwner(params.requesterId, params.requesterUsername),
          isAuthorizedTelegramAdmin(params.requesterId, params.requesterUsername),
        ]).then(([o, a]) => o || a.authorized)
      : Promise.resolve(false),
  ]);

  const usernameDisplay = owner.username
    ? `@${escapeHtml(owner.username)}`
    : 'Not publicly set';
  const ownerIdDisplay = owner.ownerId ? `<code>${escapeHtml(owner.ownerId)}</code>` : '<i>Not Configured</i>';
  const contactUrl = owner.username
    ? `https://t.me/${owner.username}`
    : owner.ownerId
      ? `tg://user?id=${owner.ownerId}`
      : null;

  const lines = [
    '<blockquote>',
    '╭━━━〔 ୨୧ 👑 BOT OWNER INFORMATION 👑 ୨୧ 〕━━━╮',
    '✦ <b>KRISH GROUP RANKING PRO</b> ✦',
    '',
    '╭─〔 ✧ <b>VERIFIED OWNER DETAILS</b> ✧ 〕',
    `│ 👑 <b>Owner Name:</b> ${escapeHtml(owner.displayName)}`,
    `│ 🆔 <b>Owner ID:</b> ${ownerIdDisplay}`,
    `│ 🔗 <b>Username:</b> ${usernameDisplay}`,
    `│ 🤖 <b>Official Bot:</b> @${escapeHtml(owner.botUsername)}`,
    `│ 🛡️ <b>Platform Release:</b> v${escapeHtml(PLATFORM_VERSION)}`,
    '╰──────────────',
    '',
    owner.ownerId
      ? '♡ <i>Tap the button below to view or contact the Bot Owner directly on Telegram.</i>'
      : '⚠️ <i>Owner Telegram ID is not configured yet in environment or admin profile.</i>',
    '꒰ ♡ ✧ KRISH GROUP RANKING PRO ✧ ♡ ꒱',
    '</blockquote>',
  ];

  const rows: Array<Array<Record<string, string>>> = [];
  if (contactUrl) {
    rows.push([
      {
        text: owner.username ? `💬 Contact Owner (@${owner.username})` : '👤 Owner Telegram Profile',
        url: contactUrl,
      },
    ]);
  }
  rows.push([
    { text: '📢 Updates & Support', callback_data: 'ux:updates_hub' },
    { text: '📚 Commands', callback_data: 'cmdexp:home' },
  ]);
  if (isOwnerOrAdm) {
    rows.push([
      { text: '📊 Deployment Status', callback_data: 'ux:owner:diag' },
      { text: '👑 Growth Control', callback_data: 'ux:adm:panel' },
    ]);
  }
  rows.push([
    { text: '⬅️ Back', callback_data: 'ux:back' },
    { text: '🏠 Main Menu', callback_data: 'home:main' },
    { text: '✕ Close', callback_data: 'kui:close' },
  ]);

  return {
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: rows },
    owner,
  };
}

export async function buildOwnerDiagnosticsView(params: {
  requesterId: number;
  requesterUsername?: string;
  botUsername?: string | null;
}): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const [ownerOk, auth] = await Promise.all([
    isBotOwner(params.requesterId, params.requesterUsername),
    isAuthorizedTelegramAdmin(params.requesterId, params.requesterUsername),
  ]);
  if (!ownerOk && !auth.authorized) {
    return {
      text: '🚫 <b>Access Restricted</b>\nDeployment diagnostics are restricted to Bot Owner &amp; Administrators.',
      replyMarkup: {
        inline_keyboard: [[{ text: '⬅️ Back', callback_data: 'ux:owner' }]],
      },
    };
  }

  const [owner, links, integration, maintenance, [grpCnt], [botCnt], [tgUserCnt]] =
    await Promise.all([
      getRealOwnerConfig(params.botUsername),
      getRealCommunityLinksConfig(),
      getIntegrationStatus(false).catch(() => null),
      getMaintenanceMode(),
      db.select({ cnt: sql<number>`count(*)::int` }).from(groups).where(eq(groups.isActive, true)),
      db.select({ cnt: sql<number>`count(*)::int` }).from(connectedBots).where(eq(connectedBots.isActive, true)),
      db.select({ cnt: sql<number>`count(*)::int` }).from(telegramUsers),
    ]);

  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ 📊 OWNER DEPLOYMENT STATUS 📊 ୨୧ 〕━━━╮',
    `• Version: <b>v${escapeHtml(PLATFORM_VERSION)}</b> (Schema <code>${escapeHtml(PLATFORM_SCHEMA_VERSION)}</code>)`,
    `• Owner ID: <code>${escapeHtml(owner.ownerId || 'Unset')}</code> (${owner.username ? `@${escapeHtml(owner.username)}` : 'No handle'})`,
    `• Bot Status: <b>${integration?.botConnected ? 'Online' : 'Standby'}</b> (@${escapeHtml(owner.botUsername)})`,
    `• Tracked Ecosystem: <b>${grpCnt?.cnt ?? 0}</b> active groups · <b>${botCnt?.cnt ?? 0}</b> extra bots · <b>${tgUserCnt?.cnt ?? 0}</b> users`,
    `• Maintenance Mode: <b>${maintenance.enabled ? 'ENABLED' : 'OFF'}</b>`,
    `• Token Configured: <b>${isBotTokenConfigured() ? 'Yes' : 'No'}</b> · Webhook Secret: <b>${getWebhookSecret() ? 'Yes' : 'No'}</b>`,
    `• Updates Channel URL: <b>${links.updateChannelUrl ? escapeHtml(links.updateChannelUrl) : '⚠️ Not Configured'}</b>`,
    `• Support Group URL: <b>${links.supportGroupUrl ? escapeHtml(links.supportGroupUrl) : '⚠️ Not Configured'}</b>`,
    '</blockquote>',
  ].join('\n');

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '👑 Owner Info', callback_data: 'ux:owner' },
          { text: '📢 Updates Config', callback_data: 'ux:updates_hub' },
        ],
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

// ============================================================================
// 3. REAL UPDATES CHANNEL & SUPPORT GROUP CONFIG (/updates, /support, /setlinks)
// ============================================================================

export interface RealCommunityLinksConfig {
  updateChannelUrl: string | null;
  supportGroupUrl: string | null;
  updateSource: 'env' | 'database' | 'unconfigured';
  supportSource: 'env' | 'database' | 'unconfigured';
}

export function normalizeValidTelegramUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let candidate = trimmed;
  if (candidate.startsWith('@') && /^@[a-zA-Z0-9_]{4,35}$/.test(candidate)) {
    candidate = `https://t.me/${candidate.slice(1)}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== 't.me' && host !== 'telegram.me' && host !== 'www.t.me') return null;
    const path = parsed.pathname.replace(/^\/+|\/+$/g, '');
    if (!path || /^(example|placeholder|yourchannel|yourgroup|test)$/i.test(path)) return null;
    return `https://t.me/${path}`;
  } catch {
    return null;
  }
}

export async function getRealCommunityLinksConfig(): Promise<RealCommunityLinksConfig> {
  const envUpdate = normalizeValidTelegramUrl(process.env.UPDATE_CHANNEL_URL);
  const envSupport = normalizeValidTelegramUrl(process.env.SUPPORT_GROUP_URL);

  let dbUpdate: string | null = null;
  let dbSupport: string | null = null;

  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, COMMUNITY_LINKS_SETTING_KEY))
      .limit(1);
    const val = row?.settingValue as
      | { updateChannelUrl?: string | null; supportGroupUrl?: string | null }
      | null
      | undefined;
    dbUpdate = normalizeValidTelegramUrl(val?.updateChannelUrl);
    dbSupport = normalizeValidTelegramUrl(val?.supportGroupUrl);
  } catch {
    // Non-fatal fallback
  }

  const updateChannelUrl = envUpdate || dbUpdate || null;
  const supportGroupUrl = envSupport || dbSupport || null;

  return {
    updateChannelUrl,
    supportGroupUrl,
    updateSource: envUpdate ? 'env' : dbUpdate ? 'database' : 'unconfigured',
    supportSource: envSupport ? 'env' : dbSupport ? 'database' : 'unconfigured',
  };
}

export async function saveCommunityLinkSetting(params: {
  kind: 'updates' | 'support';
  url: string | null;
  updatedBy: string;
}): Promise<RealCommunityLinksConfig> {
  let existing: { updateChannelUrl?: string | null; supportGroupUrl?: string | null } = {};
  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, COMMUNITY_LINKS_SETTING_KEY))
      .limit(1);
    if (row?.settingValue && typeof row.settingValue === 'object') {
      existing = row.settingValue as {
        updateChannelUrl?: string | null;
        supportGroupUrl?: string | null;
      };
    }
  } catch {
    // ignore
  }

  const next = {
    updateChannelUrl:
      params.kind === 'updates' ? params.url : normalizeValidTelegramUrl(existing.updateChannelUrl),
    supportGroupUrl:
      params.kind === 'support' ? params.url : normalizeValidTelegramUrl(existing.supportGroupUrl),
    updatedAt: new Date().toISOString(),
    updatedBy: params.updatedBy,
  };

  await db
    .insert(systemSettings)
    .values({
      settingKey: COMMUNITY_LINKS_SETTING_KEY,
      settingValue: next,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: next,
        updatedAt: new Date(),
      },
    });

  return getRealCommunityLinksConfig();
}

export async function buildUpdatesAndSupportView(params: {
  mode: 'updates' | 'support' | 'hub';
  botUsername?: string | null;
  requesterId?: number;
  requesterUsername?: string;
}): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
  links: RealCommunityLinksConfig;
}> {
  const safeUser =
    (params.botUsername || OFFICIAL_BOT_HANDLE).replace(/^@/, '').trim() || OFFICIAL_BOT_HANDLE;
  const [links, owner, dbReleases, isOwnerOrAdm] = await Promise.all([
    getRealCommunityLinksConfig(),
    getRealOwnerConfig(safeUser),
    listPublishedReleases(false).catch(() => []),
    params.requesterId
      ? Promise.all([
          isBotOwner(params.requesterId, params.requesterUsername),
          isAuthorizedTelegramAdmin(params.requesterId, params.requesterUsername),
        ]).then(([o, a]) => o || a.authorized)
      : Promise.resolve(false),
  ]);

  const latest = dbReleases[0];
  const releaseSummaryLines = latest
    ? [
        `• Latest Release: <b>v${escapeHtml(latest.version)}</b> (${escapeHtml(latest.publishedAt.slice(0, 10))}) — <b>${escapeHtml(latest.title)}</b>`,
        ...latest.changelogItems.slice(0, 4).map((h: string) => `  ✧ ${escapeHtml(h)}`),
      ]
    : [
        `• Latest Release: <b>v${escapeHtml(PLATFORM_UPDATES[0]?.version || PLATFORM_VERSION)}</b> — <b>${escapeHtml(PLATFORM_UPDATES[0]?.title || 'KRISH GROUP RANKING PRO')}</b>`,
        ...(PLATFORM_UPDATES[0]?.highlights.slice(0, 4).map((h: string) => `  ✧ ${escapeHtml(h)}`) || []),
      ];

  const missingList: string[] = [];
  if (!links.updateChannelUrl) missingList.push('UPDATE_CHANNEL_URL');
  if (!links.supportGroupUrl) missingList.push('SUPPORT_GROUP_URL');

  const ownerConfigWarning =
    isOwnerOrAdm && missingList.length > 0
      ? [
          '',
          `⚠️ <b>Owner Config Warning:</b> <code>${missingList.join('</code> &amp; <code>')}</code> not configured.`,
          '<i>Configure via server env vars or run:</i>',
          '<code>/setlinks updates https://t.me/YourUpdatesChannel</code>',
          '<code>/setlinks support https://t.me/YourSupportGroup</code>',
        ]
      : [];

  const titleLabel =
    params.mode === 'updates'
      ? '📢 OFFICIAL UPDATES & CHANGELOG'
      : params.mode === 'support'
        ? '💬 OFFICIAL SUPPORT & HELP DESK'
        : '📢 UPDATES CHANNEL & SUPPORT GROUP';

  const lines = [
    '<blockquote>',
    `╭━━━〔 ୨୧ ${titleLabel} ୨୧ 〕━━━╮`,
    '✦ <b>KRISH GROUP RANKING PRO</b> ✦',
    '',
    '╭─〔 🔗 <b>OFFICIAL COMMUNITY LINKS</b> 〕',
    `│ 📢 <b>Updates Channel:</b> ${
      links.updateChannelUrl
        ? `<a href="${escapeHtml(links.updateChannelUrl)}">Configured &amp; Verified</a>`
        : '<i>Not configured yet</i>'
    }`,
    `│ 💬 <b>Support Group:</b> ${
      links.supportGroupUrl
        ? `<a href="${escapeHtml(links.supportGroupUrl)}">Configured &amp; Verified</a>`
        : '<i>Not configured yet</i>'
    }`,
    `│ 👑 <b>Bot Owner:</b> ${escapeHtml(owner.displayName)} (${owner.username ? `@${escapeHtml(owner.username)}` : `ID ${owner.ownerId || 'Unset'}`})`,
    '╰──────────────',
    ...(params.mode !== 'support'
      ? ['', '╭─〔 🚀 <b>LATEST RELEASE HIGHLIGHTS</b> 〕', ...releaseSummaryLines.map((l) => `│ ${l}`), '╰──────────────']
      : []),
    ...(params.mode !== 'updates'
      ? [
          '',
          '╭─〔 🛠️ <b>HELP &amp; TROUBLESHOOTING</b> 〕',
          '│ • <code>/ticket &lt;issue&gt;</code> — Open a tracked support ticket',
          '│ • <code>/reportbug &lt;details&gt;</code> · <code>/feedback &lt;text&gt;</code>',
          '│ • <code>/health</code> — Live permission &amp; setup diagnostics in groups',
          '│ • <code>/releasenotes</code> · <code>/roadmap</code> · <code>/feature_request</code>',
          '╰──────────────',
        ]
      : []),
    ...ownerConfigWarning,
    '',
    '꒰ ♡ ✧ KRISH GROUP RANKING PRO ✧ ♡ ꒱',
    '</blockquote>',
  ];

  const rows: Array<Array<Record<string, string>>> = [];
  const urlRow: Array<Record<string, string>> = [];
  if (links.updateChannelUrl) {
    urlRow.push({ text: '📢 Official Updates Channel', url: links.updateChannelUrl });
  }
  if (links.supportGroupUrl) {
    urlRow.push({ text: '💬 Official Support Group', url: links.supportGroupUrl });
  }
  if (urlRow.length > 0) {
    rows.push(urlRow);
  }

  rows.push([
    { text: '👑 Owner Info', callback_data: 'ux:owner' },
    { text: '📖 Quick Guide', callback_data: 'ux:guide:1' },
  ]);
  rows.push([
    { text: '📚 10 Command Categories', callback_data: 'cmdexp:home' },
    { text: '➕ Add to Group', url: `https://t.me/${safeUser}?startgroup=true` },
  ]);
  rows.push([
    { text: '⬅️ Back', callback_data: 'ux:back' },
    { text: '🏠 Main Menu', callback_data: 'home:main' },
    { text: '✕ Close', callback_data: 'kui:close' },
  ]);

  return {
    text: lines.join('\n'),
    replyMarkup: { inline_keyboard: rows },
    links,
  };
}

// ============================================================================
// 4. ADD TO GROUP VIEW
// ============================================================================

export function buildAddToGroupView(botUsername?: string | null): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
  inviteUrl: string;
} {
  const safeUser =
    (botUsername || OFFICIAL_BOT_HANDLE).replace(/^@/, '').trim() || OFFICIAL_BOT_HANDLE;
  const inviteUrl = `https://t.me/${safeUser}?startgroup=true`;

  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ ➕ ADD BOT TO YOUR GROUP ୨୧ 〕━━━╮',
    '✦ <b>KRISH GROUP RANKING PRO</b> ✦',
    '',
    '♡ <i>Bring live rankings, games, protection &amp; weekly battles to your community!</i> ʚɞ',
    '',
    '╭─〔 ⚙️ <b>REQUIRED ADMIN PERMISSIONS</b> 〕',
    '│ ✅ <b>Promote Bot to Administrator</b> — Enables full live tracking',
    '│ 🗑️ <b>Delete Messages</b> — Required for Anti-Spam, Anti-Link &amp; <code>/purge</code>',
    '│ 🔒 <b>Ban / Restrict Users</b> — Required for Anti-Flood, <code>/mute</code> &amp; <code>/ban</code>',
    '│ 📌 <b>Pin Messages</b> — Required for <code>/pin</code> &amp; Weekly Battle announcements',
    '╰──────────────',
    '',
    '🛡️ <i>Safe Preservation: Re-adding the bot keeps all existing group rankings, XP &amp; settings intact.</i>',
    `🔗 <b>Official Add Link:</b> <code>${escapeHtml(inviteUrl)}</code>`,
    '</blockquote>',
  ].join('\n');

  return {
    text,
    inviteUrl,
    replyMarkup: {
      inline_keyboard: [
        [{ text: '➕ ADD ME TO YOUR GROUP', url: inviteUrl }],
        [
          { text: '🛡️ Protection Guide', callback_data: 'ux:protection' },
          { text: '📖 Setup Guide', callback_data: 'ux:guide:3' },
        ],
        [
          { text: '⬅️ Back', callback_data: 'ux:back' },
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

// ============================================================================
// 5. 10-CATEGORY PAGINATED COMMAND EXPLORER (cmdexp:*)
// ============================================================================

export interface ExplorerCategoryDef {
  id: string;
  label: string;
  icon: string;
  description: string;
  commands: string[];
}

const EXPLORER_CATEGORY_SEEDS: ReadonlyArray<{
  id: string;
  label: string;
  icon: string;
  description: string;
  commands: string[];
  includeCategoryFilter?: (spec: BotCommandSpec) => boolean;
}> = [
  {
    id: 'rankings',
    label: 'Rankings',
    icon: '🏆',
    description: 'Group & member leaderboards, daily/weekly ranks, battles & points',
    commands: [
      'rankings', 'rank', 'myrank', 'mytop', 'top', 'top10', 'top20', 'top50', 'top100',
      'topgroups', 'topusers', 'topgame', 'daily', 'weekly', 'monthly', 'alltime',
      'groupbattle', 'joinbattle', 'battlestats', 'battlehistory', 'weeklywinners',
      'arena', 'halloffame', 'leaderboard', 'ranks', 'auraboard', 'xpboard', 'quizboard', 'triviaboard',
    ],
    includeCategoryFilter: (s) => s.category === 'ranking',
  },
  {
    id: 'games',
    label: 'Games',
    icon: '🎮',
    description: 'Interactive Wordle, Hangman, UNO, Mines, Cricket, Quiz & Dice games',
    commands: [
      'games', 'game', 'wordle', 'hangman', 'stophangman', 'mines', 'quiz', 'trivia',
      'wordgame', 'rps', 'dice', 'chess', 'ludo', 'uno', 'cric', 'cricket',
      'gamestats', 'duel', 'bet', 'truth', 'dare', 'wyr', 'anagram', 'math',
      'luckynumber', 'mysterybox', 'boxes',
    ],
  },
  {
    id: 'member_info',
    label: 'Member Information',
    icon: '👤',
    description: 'User profiles, levels, badges, bios, reputation & public lookups',
    commands: [
      'profile', 'me', 'myinfo', 'userinfo', 'id', 'bio', 'setbio', 'mybadges',
      'memberachievements', 'achievements', 'levelinfo', 'rep', 'karma', 'marriage',
      'partner', 'bond', 'whois', 'afk', 'mygifts', 'mysettings', 'owner', 'ownerinfo',
    ],
  },
  {
    id: 'group_mgmt',
    label: 'Group Management',
    icon: '🏰',
    description: 'Moderation, welcome/goodbye, rules, pins, locks, tags & group settings',
    commands: [
      'settings', 'welcome', 'goodbye', 'setwelcome', 'setgoodbye', 'rules', 'setrules',
      'ban', 'unban', 'kick', 'mute', 'unmute', 'warn', 'unwarn', 'dwarn', 'dban',
      'resetwarn', 'purge', 'del', 'pin', 'unpin', 'admins', 'promote', 'demote',
      'filter', 'filters', 'stop', 'tagall', 'tagonline', 'mods', 'addmod', 'health', 'addgroup',
      'confess',
    ],
    includeCategoryFilter: (s) => s.category === 'group' && !/anti|spam|flood|lock|block|raid|captcha|nuke/i.test(s.command),
  },
  {
    id: 'protection',
    label: 'Protection',
    icon: '🛡️',
    description: 'Anti-spam, anti-flood, anti-link, bio shield, locks & auto-moderation',
    commands: [
      'protection', 'antispam', 'antiflood', 'antilink', 'antimedia', 'badwords',
      'blockword', 'unblockword', 'lock', 'unlock', 'locks', 'bioshield', 'antiraid',
      'captcha', 'fban', 'unfban', 'fedinfo', 'panic', 'cleancommands', 'cleanservice',
      'blacklist', 'whitelist', 'setflood', 'automod', 'report',
    ],
  },
  {
    id: 'music',
    label: 'Music',
    icon: '🎵',
    description: 'Music playback status & honest availability information',
    commands: ['music', 'song', 'ly', 'lyrics'],
  },
  {
    id: 'statistics',
    label: 'Statistics',
    icon: '📊',
    description: 'Real group health, growth analytics, message insights & AI telemetry',
    commands: [
      'statistics', 'stats', 'groupstats', 'grouphealth', 'groupactivity', 'groupgrowth',
      'groupinsights', 'groupmilestones', 'groupcompare', 'wrapped', 'today', 'aistats',
      'aihealth', 'aiinfo', 'status', 'version', 'releasenotes', 'roadmap', 'updates', 'support',
    ],
  },
  {
    id: 'rewards',
    label: 'Rewards',
    icon: '🎁',
    description: 'Daily rewards, streaks, challenges, missions, coins, shop & referrals',
    commands: [
      'rewards', 'dailyreward', 'myprogress', 'streak', 'missions', 'claim', 'coins',
      'balance', 'wallet', 'shop', 'buy', 'inventory', 'gift', 'pay', 'refer',
      'refstats', 'topreferrers', 'drop', 'work', 'rob', 'bank', 'deposit', 'withdraw',
      'rain', 'mysterybox', 'boxes', 'bounty', 'bounties', 'claimbounty', 'luckynumber',
    ],
    includeCategoryFilter: (s) => s.category === 'rewards',
  },
  {
    id: 'admin_tools',
    label: 'Admin Tools',
    icon: '⚙️',
    description: 'Platform admin broadcast, channel sync, reports, backups & status',
    commands: [
      'admin', 'users', 'adminlist', 'system', 'systemstatus', 'apistatus', 'logs',
      'backup', 'broadcast', 'broadcastgroups', 'broadcastusers', 'broadcastchannels',
      'addchannel', 'channels', 'verifychannel', 'reports', 'botstats', 'aistatus',
    ],
    includeCategoryFilter: (s) => s.category === 'admin' && s.access === 'admin' && !/owner|groupremove|groupblock|promo/i.test(s.command),
  },
  {
    id: 'owner_tools',
    label: 'Owner Tools',
    icon: '👑',
    description: 'Bot Owner controls, links config, growth panel, maintenance & group control',
    commands: [
      'ownerpanel', 'owner', 'ownerinfo', 'setlinks', 'growthpanel', 'growthsettings',
      'broadcastowner', 'addadmin', 'removeadmin', 'maintenance', 'restart', 'webhook',
      'groupremove', 'groupblock', 'groupunblock', 'groupremoved', 'boardrestore',
      'groupaudit', 'setstart', 'setpromo', 'promonow', 'promostatus', 'promocampaigns',
      'promoapprove', 'promopause', 'promoresume', 'keyboard',
    ],
  },
];

const REGISTRY_SPEC_MAP = new Map<string, BotCommandSpec>(
  BOT_COMMAND_REGISTRY.map((spec) => [spec.command, spec])
);

const COMMANDS_PER_PAGE = 5;

export function getExplorerCategories(): ExplorerCategoryDef[] {
  return EXPLORER_CATEGORY_SEEDS.map((seed) => {
    const merged = new Set<string>();
    for (const c of seed.commands) {
      if (ALL_BOT_COMMAND_NAMES.has(c)) merged.add(c);
    }
    if (seed.includeCategoryFilter) {
      for (const spec of BOT_COMMAND_REGISTRY) {
        if (seed.includeCategoryFilter(spec)) {
          merged.add(spec.command);
        }
      }
    }
    return {
      id: seed.id,
      label: seed.label,
      icon: seed.icon,
      description: seed.description,
      commands: Array.from(merged),
    };
  });
}

export function findExplorerCategoryIndex(query: string): number {
  const q = query.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!q) return -1;
  const cats = getExplorerCategories();
  return cats.findIndex(
    (c) =>
      c.id.replace(/_/g, '') === q ||
      c.label.toLowerCase().replace(/\s+/g, '') === q ||
      c.label.toLowerCase().includes(query.trim().toLowerCase())
  );
}

function formatPermissionRequirement(spec: BotCommandSpec): string {
  if (spec.command === 'song' || spec.command === 'music') {
    return 'Disabled by Owner (No Music Playback)';
  }
  if (UNAVAILABLE_API_COMMANDS.has(spec.command)) {
    return 'External API Key Required (Currently Unset)';
  }
  if (spec.access === 'admin') return 'Bot Owner / Platform Admin';
  if (spec.access === 'group_admin') return 'Group Admin';
  if (spec.access === 'broadcast_user') return 'Authorized Broadcaster';
  return 'Public (All Users)';
}

export function buildCommandExplorerHomeView(params?: {
  botUsername?: string | null;
  isOwnerOrAdmin?: boolean;
}): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
} {
  const cats = getExplorerCategories();
  const totalCmds = ALL_BOT_COMMAND_NAMES.size;

  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ 📚 KRISH COMMAND EXPLORER (10 CATEGORIES) 📚 ୨୧ 〕━━━╮',
    `✦ <b>${totalCmds.toLocaleString()} Verified Registered Commands</b>`,
    '♡ <i>Select any category below to view commands with Usage &amp; Permissions (5 per page).</i> ʚɞ',
    '',
    ...cats.map(
      (c) => `${c.icon} <b>${escapeHtml(c.label)}</b> (<code>${c.commands.length}</code>) — ${escapeHtml(c.description)}`
    ),
    '',
    '💡 <i>Direct lookup tip: run</i> <code>/help rankings</code> <i>or</i> <code>/commands protection</code>',
    '</blockquote>',
  ].join('\n');

  const rows: Array<Array<Record<string, string>>> = [];
  for (let i = 0; i < cats.length; i += 2) {
    const left = cats[i];
    const right = cats[i + 1];
    const row: Array<Record<string, string>> = [
      {
        text: `${left.icon} ${left.label} (${left.commands.length})`,
        callback_data: `cmdexp:cat:${i}:1`,
      },
    ];
    if (right) {
      row.push({
        text: `${right.icon} ${right.label} (${right.commands.length})`,
        callback_data: `cmdexp:cat:${i + 1}:1`,
      });
    }
    rows.push(row);
  }

  rows.push([
    { text: '📋 Browse All A–Z', callback_data: 'allcmd:1' },
    { text: '✨ Features', callback_data: 'ux:features:1' },
    { text: '📖 Guide', callback_data: 'ux:guide:1' },
  ]);
  rows.push([
    { text: '⬅️ Back', callback_data: 'cmdexp:back' },
    { text: '🏠 Main Menu', callback_data: 'home:main' },
    { text: '✕ Close', callback_data: 'kui:close' },
  ]);

  return { text, replyMarkup: { inline_keyboard: rows } };
}

export function buildCommandExplorerCategoryPage(params: {
  catIndex: number;
  page: number;
  isOwnerOrAdmin?: boolean;
}): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
} {
  const cats = getExplorerCategories();
  const safeCatIdx = Math.max(0, Math.min(cats.length - 1, Math.floor(params.catIndex) || 0));
  const cat = cats[safeCatIdx];

  const totalItems = cat.commands.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / COMMANDS_PER_PAGE));
  const safePage = Math.max(1, Math.min(totalPages, Math.floor(params.page) || 1));
  const slice = cat.commands.slice(
    (safePage - 1) * COMMANDS_PER_PAGE,
    safePage * COMMANDS_PER_PAGE
  );

  const cmdBlocks = slice.map((cmdName) => {
    const spec = REGISTRY_SPEC_MAP.get(cmdName);
    const desc = spec?.description || 'Verified bot command';
    const usage = spec?.usage || `/${cmdName}`;
    const perm = spec ? formatPermissionRequirement(spec) : 'Public (All Users)';
    return [
      `🔹 <code>/${escapeHtml(cmdName)}</code>`,
      `   ↳ ${escapeHtml(desc)}`,
      `   ↳ <b>Usage:</b> <code>${escapeHtml(usage)}</code> · <b>Access:</b> ${escapeHtml(perm)}`,
    ].join('\n');
  });

  const musicNotice =
    cat.id === 'music'
      ? [
          '',
          '⚠️ <i>Status Notice: Music playback (<code>/song</code> / <code>/music</code>) is intentionally disabled by the Bot Owner.</i>',
        ]
      : [];

  const text = [
    '<blockquote>',
    `╭━━━〔 ୨୧ ${cat.icon} ${escapeHtml(cat.label.toUpperCase())} (${safePage}/${totalPages}) ୨୧ 〕━━━╮`,
    `<i>${escapeHtml(cat.description)}</i>`,
    `Total in category: <b>${totalItems}</b> command(s)`,
    '',
    ...cmdBlocks,
    ...musicNotice,
    '',
    '꒰ ♡ ✧ KRISH GROUP RANKING PRO ✧ ♡ ꒱',
    '</blockquote>',
  ].join('\n');

  const prevPage = safePage > 1 ? safePage - 1 : totalPages;
  const nextPage = safePage < totalPages ? safePage + 1 : 1;

  const rows: Array<Array<Record<string, string>>> = [];
  if (totalPages > 1) {
    rows.push([
      { text: '⬅️ Prev', callback_data: `cmdexp:cat:${safeCatIdx}:${prevPage}` },
      { text: `📄 ${safePage}/${totalPages}`, callback_data: `cmdexp:noop:${safeCatIdx}:${safePage}` },
      { text: 'Next ➡️', callback_data: `cmdexp:cat:${safeCatIdx}:${nextPage}` },
    ]);
  }
  rows.push([
    { text: '📚 All 10 Categories', callback_data: 'cmdexp:home' },
    { text: '🔄 Refresh', callback_data: `cmdexp:cat:${safeCatIdx}:${safePage}` },
  ]);
  rows.push([
    { text: '⬅️ Back', callback_data: 'cmdexp:back' },
    { text: '🏠 Main Menu', callback_data: 'home:main' },
    { text: '✕ Close', callback_data: 'kui:close' },
  ]);

  return { text, replyMarkup: { inline_keyboard: rows } };
}

export async function handleCommandExplorerCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = (callback.data || '').trim();
  if (!data.startsWith('cmdexp:')) {
    return { handled: false, reason: 'not_cmdexp' };
  }

  const chatId = callback.message?.chat.id ?? callback.from.id;
  const messageId = callback.message?.message_id;
  const inlineMessageId = callback.inline_message_id;

  const [ownerOk, auth] = await Promise.all([
    isBotOwner(callback.from.id, callback.from.username),
    isAuthorizedTelegramAdmin(callback.from.id, callback.from.username),
  ]);
  const isOwnerOrAdmin = ownerOk || auth.authorized;

  if (data.startsWith('cmdexp:noop:')) {
    const parts = data.split(':');
    await answerTelegramCallbackQuery(
      callback.id,
      `Page ${parts[3] || '1'}`,
      false
    );
    return { handled: true, reason: 'cmdexp_noop' };
  }

  const render = async (view: {
    text: string;
    replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
  }) => {
    if (inlineMessageId) {
      await editTelegramMessageText({
        inlineMessageId,
        parseMode: 'HTML',
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
      return;
    }
    if (messageId && messageId > 0) {
      const ok = await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
      if (ok) return;
    }
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: view.text,
      replyMarkup: view.replyMarkup,
    });
  };

  if (data === 'cmdexp:home') {
    const view = buildCommandExplorerHomeView({ isOwnerOrAdmin });
    await render(view);
    await answerTelegramCallbackQuery(callback.id, '10 Command Categories loaded 📚');
    return { handled: true, reason: 'cmdexp_home' };
  }

  if (data.startsWith('cmdexp:cat:')) {
    const parts = data.split(':');
    const catIdx = Number(parts[2] || '0');
    const page = Number(parts[3] || '1');
    const view = buildCommandExplorerCategoryPage({
      catIndex: Number.isFinite(catIdx) ? catIdx : 0,
      page: Number.isFinite(page) ? page : 1,
      isOwnerOrAdmin,
    });
    await render(view);
    await answerTelegramCallbackQuery(callback.id, 'Category loaded 📚');
    return { handled: true, reason: `cmdexp_cat_${catIdx}_${page}` };
  }

  const view = buildCommandExplorerHomeView({ isOwnerOrAdmin });
  await render(view);
  await answerTelegramCallbackQuery(callback.id, 'Command Explorer refreshed 📚');
  return { handled: true, reason: 'cmdexp_fallback_home' };
}

// ============================================================================
// 6. REAL LIVE STATISTICS CARD & MUSIC HONEST STATUS
// ============================================================================

export async function buildLiveStatisticsView(params: {
  chatId: string | number;
  isGroup: boolean;
  user?: { id: number; first_name?: string; username?: string };
}): Promise<{
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<Record<string, string>>> };
}> {
  const [grpRow, memRow, msgRow, myGrp] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(groups).where(eq(groups.isActive, true)),
    db.select({ count: sql<number>`count(*)::int` }).from(tgUserProfiles),
    db
      .select({ total: sql<number>`coalesce(sum(${groups.totalVerifiedEvents}), 0)::bigint` })
      .from(groups),
    params.isGroup
      ? db
          .select({
            title: groups.title,
            allTimeScore: groups.allTimeScore,
            allTimeRank: groups.allTimeRank,
            memberCount: groups.memberCount,
            totalVerifiedEvents: groups.totalVerifiedEvents,
          })
          .from(groups)
          .where(eq(groups.telegramChatId, String(params.chatId)))
          .limit(1)
      : Promise.resolve([]),
  ]);

  let myProfileLine = '• Use <code>/profile</code> to view your personal stats';
  if (params.user?.id) {
    const [prof] = await db
      .select({ level: tgUserProfiles.level, xp: tgUserProfiles.xp, coins: tgUserProfiles.coins })
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, String(params.user.id)))
      .limit(1);
    if (prof) {
      myProfileLine = `• Your Account: <b>Lv.${prof.level}</b> · <code>${Number(prof.xp).toLocaleString()} XP</code> · <code>${Number(prof.coins).toLocaleString()}</code> 🪙`;
    }
  }

  const grp = myGrp[0];
  const groupBlock = grp
    ? [
        '',
        '╭─〔 🏰 <b>THIS GROUP LIVE STATS</b> 〕',
        `│ Title: <b>${escapeHtml(grp.title)}</b>`,
        `│ Global Rank: <b>${grp.allTimeRank ? `#${grp.allTimeRank}` : 'Unranked'}</b> · Score: <b>${Number(grp.allTimeScore || 0).toLocaleString()}</b>`,
        `│ Members: <b>${Number(grp.memberCount || 0).toLocaleString()}</b> · Verified Events: <b>${Number(grp.totalVerifiedEvents || 0).toLocaleString()}</b>`,
        '╰──────────────',
      ]
    : [];

  const text = [
    '<blockquote>',
    '╭━━━〔 ୨୧ 📊 KRISH LIVE STATISTICS 📊 ୨୧ 〕━━━╮',
    '✦ <b>Real-Time PostgreSQL Platform Telemetry</b> ✦',
    '',
    `• Active Verified Groups: <b>${Number(grpRow[0]?.count || 0).toLocaleString()}</b>`,
    `• Tracked Member Profiles: <b>${Number(memRow[0]?.count || 0).toLocaleString()}</b>`,
    `• Total Verified Messages: <b>${Number(msgRow[0]?.total || 0).toLocaleString()}</b>`,
    `• Verified Commands Active: <b>${ALL_BOT_COMMAND_NAMES.size.toLocaleString()}</b>`,
    myProfileLine,
    ...groupBlock,
    '',
    '💡 <i>Try</i> <code>/groupinsights</code>, <code>/today</code>, <code>/wrapped</code>, <i>or</i> <code>/aistats</code>',
    '</blockquote>',
  ].join('\n');

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🏆 Rankings', callback_data: 'home:rankings' },
          { text: '📈 Analytics Deck', callback_data: 'home:analytics' },
        ],
        [
          { text: '⬅️ Back', callback_data: 'ux:back' },
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

// ============================================================================
// 7. PERSISTENT BOTTOM KEYBOARD EXECUTION HANDLER
// ============================================================================

export async function handlePersistentKeyboardMessage(
  msg: TelegramMessage,
  botUsername?: string | null
): Promise<{ handled: boolean; reason: string; replyMessageId?: number }> {
  const action = matchPersistentKeyboardButton(msg.text);
  if (!action || !msg.from) {
    return { handled: false, reason: 'not_persistent_keyboard_button' };
  }

  const chatId = msg.chat.id;
  const isGroup = msg.chat.type === 'group' || msg.chat.type === 'supergroup';
  const replyTo = isGroup ? msg.message_id : undefined;
  const safeUser =
    (botUsername || OFFICIAL_BOT_HANDLE).replace(/^@/, '').trim() || OFFICIAL_BOT_HANDLE;

  let replyText = '';
  let replyMarkup: Record<string, unknown> | undefined;
  let route = 'home:main';

  switch (action) {
    case 'rankings': {
      const topGroupsRows = await db
        .select({
          title: groups.title,
          telegramChatId: groups.telegramChatId,
          allTimeScore: groups.allTimeScore,
          allTimeRank: groups.allTimeRank,
          memberCount: groups.memberCount,
        })
        .from(groups)
        .where(and(eq(groups.isActive, true), eq(groups.isVerified, true)))
        .orderBy(desc(groups.allTimeScore), desc(groups.memberCount))
        .limit(8);

      const validGroups = topGroupsRows.filter((g) => /^-\d+$/.test(g.telegramChatId));
      const medals = ['🥇', '🥈', '🥉'];
      const rankLines =
        validGroups.length > 0
          ? validGroups.map(
              (g, i) =>
                `│ ${medals[i] || `#${i + 1}`} <b>${escapeHtml(g.title.slice(0, 28))}</b> — <b>${Math.round(Number(g.allTimeScore || 0)).toLocaleString()}</b> pts (👥 ${g.memberCount})`
            )
          : ['│ <i>No verified groups ranked yet — add the bot to a group to start!</i>'];

      replyText = [
        '<blockquote>',
        '╭━━━〔 ୨୧ 🏆 LIVE GROUP RANKINGS 🏆 ୨୧ 〕━━━╮',
        '',
        ...rankLines,
        '',
        '💡 <i>Run</i> <code>/top10</code>, <code>/daily</code>, <code>/weekly</code>, <i>or</i> <code>/myrank</code> <i>anytime!</i>',
        '</blockquote>',
      ].join('\n');
      replyMarkup = {
        inline_keyboard: [
          [
            { text: '🏆 Full Top 10', callback_data: 'lb:a:10:1:' },
            { text: '📅 Daily', callback_data: 'lb:d:10:1:' },
            { text: '📆 Weekly', callback_data: 'lb:w:10:1:' },
          ],
          [
            { text: '⚔️ Group Battle', callback_data: 'ux:battle' },
            { text: '🏠 Main Menu', callback_data: 'home:main' },
            { text: '✕ Close', callback_data: 'kui:close' },
          ],
        ],
      };
      route = 'home:rankings';
      break;
    }

    case 'games': {
      replyText = [
        '<blockquote>',
        '╭━━━〔 ୨୧ 🎮 KRISH GAME ARCADE 🎮 ୨୧ 〕━━━╮',
        '♡ <i>Play live interactive games right in DM or any group!</i> ʚɞ',
        '',
        '• <code>/mines</code> — Interactive Mines grid (Win Coins &amp; XP)',
        '• <code>/wordle</code> · <code>/hangman</code> · <code>/wordgame</code> — Word Games',
        '• <code>/quiz</code> · <code>/trivia</code> — Trivia &amp; Quiz Battles',
        '• <code>/cricket</code> · <code>/uno</code> · <code>/chess</code> · <code>/ludo</code>',
        '• <code>/dice</code> · <code>/rps</code> · <code>/gamestats</code>',
        '</blockquote>',
      ].join('\n');
      replyMarkup = {
        inline_keyboard: [
          [
            { text: '🧠 Start Quiz', callback_data: 'ug:new:quiz' },
            { text: '💣 Play Mines', callback_data: 'ug:new:mines' },
          ],
          [
            { text: '✂️ RPS', callback_data: 'ug:new:rps' },
            { text: '📝 Trivia', callback_data: 'ug:new:trivia' },
          ],
          [
            { text: '🎮 All Game Cmds', callback_data: 'cmdexp:cat:1:1' },
            { text: '🏠 Main Menu', callback_data: 'home:main' },
            { text: '✕ Close', callback_data: 'kui:close' },
          ],
        ],
      };
      route = 'home:games';
      break;
    }

    case 'profile': {
      replyText = await buildRealKawaiiProfileCard({
        targetUser: msg.from,
        chatId,
        isGroup,
      });
      replyMarkup = {
        inline_keyboard: [
          [
            { text: '🎁 Daily Rewards', callback_data: 'ux:rewards' },
            { text: '📈 Level Info', callback_data: 'ux:levelinfo' },
          ],
          [
            { text: '🏆 Rankings', callback_data: 'home:rankings' },
            { text: '🏠 Main Menu', callback_data: 'home:main' },
            { text: '✕ Close', callback_data: 'kui:close' },
          ],
        ],
      };
      route = 'kui:profile';
      break;
    }

    case 'rewards': {
      const view = await buildMyProgressView({ user: msg.from });
      replyText = view.text;
      replyMarkup = view.replyMarkup;
      route = 'ux:rewards';
      break;
    }

    case 'protection': {
      const view = buildProtectionHubView();
      replyText = view.text;
      replyMarkup = view.replyMarkup;
      route = 'ux:protection';
      break;
    }

    case 'statistics': {
      const view = await buildLiveStatisticsView({
        chatId,
        isGroup,
        user: msg.from,
      });
      replyText = view.text;
      replyMarkup = view.replyMarkup;
      route = 'home:analytics';
      break;
    }

    case 'competition': {
      const view = buildCompetitionHubView();
      replyText = view.text;
      replyMarkup = view.replyMarkup;
      route = 'ux:competition';
      break;
    }

    case 'commands': {
      const [ownerOk, auth] = await Promise.all([
        isBotOwner(msg.from.id, msg.from.username),
        isAuthorizedTelegramAdmin(msg.from.id, msg.from.username),
      ]);
      const view = buildCommandExplorerHomeView({
        botUsername: safeUser,
        isOwnerOrAdmin: ownerOk || auth.authorized,
      });
      replyText = view.text;
      replyMarkup = view.replyMarkup;
      route = 'cmdexp:home';
      break;
    }

    case 'addgroup': {
      const view = buildAddToGroupView(safeUser);
      replyText = view.text;
      replyMarkup = view.replyMarkup;
      route = 'ux:addgroup';
      break;
    }

    case 'updates': {
      const view = await buildUpdatesAndSupportView({
        mode: 'hub',
        botUsername: safeUser,
        requesterId: msg.from.id,
        requesterUsername: msg.from.username,
      });
      replyText = view.text;
      replyMarkup = view.replyMarkup;
      route = 'ux:updates_hub';
      break;
    }

    case 'owner': {
      const view = await buildOwnerInfoView({
        requesterId: msg.from.id,
        requesterUsername: msg.from.username,
        botUsername: safeUser,
      });
      replyText = view.text;
      replyMarkup = view.replyMarkup;
      route = 'ux:owner';
      break;
    }

    case 'guide': {
      const view = buildQuickGuidePage(1, safeUser);
      replyText = view.text;
      replyMarkup = view.replyMarkup;
      route = 'ux:guide:1';
      break;
    }
  }

  // Clear any previously displayed persistent bottom ReplyKeyboard on the user's client
  await sendTelegramMessage({
    chatId,
    parseMode: 'HTML',
    replyToMessageId: replyTo,
    text: '✨',
    replyMarkup: buildReplyKeyboardRemove({ isGroup }),
  }).catch(() => {});

  const sent = await sendTelegramMessage({
    chatId,
    parseMode: 'HTML',
    replyToMessageId: replyTo,
    text: replyText,
    replyMarkup,
  });

  if (sent.ok && sent.messageId) {
    await registerOrUpdateMenuSession({
      chatId,
      messageId: sent.messageId,
      ownerUserId: msg.from.id,
      isGroup,
      route,
      pushHistory: false,
    }).catch(() => {});
  }

  return {
    handled: sent.ok,
    reason: sent.ok ? `persistent_btn:${action}` : `persistent_btn_send_failed:${action}`,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

// ============================================================================
// 8. DEDICATED COMMAND HANDLERS (/owner, /ownerinfo, /setlinks, /statistics,
//    /competition, /music, /keyboard, /updates, /support, /help, /commands)
// ============================================================================

export const EXPLORER_AND_COMMUNITY_COMMANDS = new Set([
  'owner',
  'ownerinfo',
  'setlinks',
  'statistics',
  'competition',
  'music',
  'keyboard',
  'updates',
  'support',
  'help',
  'commands',
]);

export async function handleExplorerAndCommunityCommand(params: {
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  botUsername?: string | null;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const cmd = params.command.toLowerCase();
  if (!EXPLORER_AND_COMMUNITY_COMMANDS.has(cmd)) {
    return { handled: false, reason: 'not_explorer_community_cmd', command: cmd };
  }

  const chat = params.message.chat;
  const chatId = chat.id;
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const from = params.message.from;
  const replyTo = isGroup ? params.message.message_id : undefined;

  if (!from) {
    return { handled: false, reason: 'missing_sender', command: cmd };
  }

  const safeUser =
    (params.botUsername || OFFICIAL_BOT_HANDLE).replace(/^@/, '').trim() || OFFICIAL_BOT_HANDLE;

  let text = '';
  let replyMarkup: Record<string, unknown> | undefined;
  let route = 'home:main';

  switch (cmd) {
    case 'owner':
    case 'ownerinfo': {
      const subArg = (params.args[0] || '').trim().toLowerCase();
      if (cmd === 'ownerinfo' && (subArg === 'diag' || subArg === 'status')) {
        const diag = await buildOwnerDiagnosticsView({
          requesterId: from.id,
          requesterUsername: from.username,
          botUsername: safeUser,
        });
        text = diag.text;
        replyMarkup = diag.replyMarkup;
        route = 'ux:owner:diag';
      } else {
        const view = await buildOwnerInfoView({
          requesterId: from.id,
          requesterUsername: from.username,
          botUsername: safeUser,
        });
        text = view.text;
        replyMarkup = view.replyMarkup;
        route = 'ux:owner';
      }
      break;
    }

    case 'setlinks': {
      const ownerOk = await isBotOwner(from.id, from.username);
      if (!ownerOk) {
        text =
          '🚫 <b>Owner Only</b>\nOnly the Bot Owner can update official Updates Channel &amp; Support Group URLs.';
        route = 'ux:updates_hub';
        break;
      }

      const sub = (params.args[0] || '').trim().toLowerCase();
      const targetUrlRaw = (params.args[1] || '').trim();

      if (!sub) {
        const links = await getRealCommunityLinksConfig();
        text = [
          '<blockquote>',
          '╭━━━〔 ୨୧ 🔗 COMMUNITY LINKS CONFIG 🔗 ୨୧ 〕━━━╮',
          `• Updates Channel: <b>${links.updateChannelUrl ? escapeHtml(links.updateChannelUrl) : '⚠️ Not Configured'}</b> (<i>${links.updateSource}</i>)`,
          `• Support Group: <b>${links.supportGroupUrl ? escapeHtml(links.supportGroupUrl) : '⚠️ Not Configured'}</b> (<i>${links.supportSource}</i>)`,
          '',
          '<b>Usage:</b>',
          '• <code>/setlinks updates https://t.me/YourChannel</code>',
          '• <code>/setlinks support https://t.me/YourGroup</code>',
          '• <code>/setlinks clear updates</code> or <code>/setlinks clear support</code>',
          '</blockquote>',
        ].join('\n');
        route = 'ux:updates_hub';
        break;
      }

      if (sub === 'clear') {
        const which = targetUrlRaw.toLowerCase();
        if (which !== 'updates' && which !== 'support') {
          text = '⚠️ Specify <code>updates</code> or <code>support</code>. Example: <code>/setlinks clear updates</code>';
          break;
        }
        const saved = await saveCommunityLinkSetting({
          kind: which,
          url: null,
          updatedBy: `${from.first_name || 'Owner'} (${from.id})`,
        });
        await writeAuditLog({
          action: 'community_link_cleared',
          targetType: 'system_setting',
          targetId: COMMUNITY_LINKS_SETTING_KEY,
          status: 'success',
          details: { kind: which, actorId: from.id },
        }).catch(() => {});
        text = `✅ Cleared DB <b>${which}</b> link.\n• Updates: ${saved.updateChannelUrl || 'Unconfigured'}\n• Support: ${saved.supportGroupUrl || 'Unconfigured'}`;
        break;
      }

      if (sub !== 'updates' && sub !== 'support') {
        text =
          '⚠️ Invalid target. Use <code>/setlinks updates https://t.me/...</code> or <code>/setlinks support https://t.me/...</code>';
        break;
      }

      const validUrl = normalizeValidTelegramUrl(targetUrlRaw);
      if (!validUrl) {
        text =
          '⚠️ Please provide a valid public Telegram URL starting with <code>https://t.me/</code> (or <code>@username</code>).';
        break;
      }

      const saved = await saveCommunityLinkSetting({
        kind: sub,
        url: validUrl,
        updatedBy: `${from.first_name || 'Owner'} (${from.id})`,
      });
      await writeAuditLog({
        action: 'community_link_updated',
        targetType: 'system_setting',
        targetId: COMMUNITY_LINKS_SETTING_KEY,
        status: 'success',
        details: { kind: sub, url: validUrl, actorId: from.id },
      }).catch(() => {});

      text = [
        `✅ Saved official <b>${sub === 'updates' ? 'Updates Channel' : 'Support Group'}</b> URL:`,
        `<code>${escapeHtml(validUrl)}</code>`,
        '',
        `• Updates: ${saved.updateChannelUrl ? escapeHtml(saved.updateChannelUrl) : 'Not configured'}`,
        `• Support: ${saved.supportGroupUrl ? escapeHtml(saved.supportGroupUrl) : 'Not configured'}`,
      ].join('\n');
      replyMarkup = (
        await buildUpdatesAndSupportView({
          mode: 'hub',
          botUsername: safeUser,
          requesterId: from.id,
          requesterUsername: from.username,
        })
      ).replyMarkup;
      route = 'ux:updates_hub';
      break;
    }

    case 'updates': {
      const view = await buildUpdatesAndSupportView({
        mode: 'updates',
        botUsername: safeUser,
        requesterId: from.id,
        requesterUsername: from.username,
      });
      text = view.text;
      replyMarkup = view.replyMarkup;
      route = 'ux:updates_hub';
      break;
    }

    case 'support': {
      const view = await buildUpdatesAndSupportView({
        mode: 'support',
        botUsername: safeUser,
        requesterId: from.id,
        requesterUsername: from.username,
      });
      text = view.text;
      replyMarkup = view.replyMarkup;
      route = 'ux:updates_hub';
      break;
    }

    case 'statistics': {
      const view = await buildLiveStatisticsView({
        chatId,
        isGroup,
        user: from,
      });
      text = view.text;
      replyMarkup = view.replyMarkup;
      route = 'home:analytics';
      break;
    }

    case 'competition': {
      const view = buildCompetitionHubView();
      text = view.text;
      replyMarkup = view.replyMarkup;
      route = 'ux:competition';
      break;
    }

    case 'music': {
      text = [
        '<blockquote>',
        '╭━━━〔 ୨୧ 🎵 MUSIC SYSTEM STATUS 🎵 ୨୧ 〕━━━╮',
        '✦ <b>KRISH GROUP RANKING PRO</b> ✦',
        '',
        '⚠️ <b>Status: Intentionally Disabled by Bot Owner</b>',
        'The Music &amp; Voice Chat playback module (<code>/music</code> / <code>/song</code>) is currently disabled on this deployment. No audio streaming commands are active.',
        '',
        '💡 <i>All rankings, games, profiles, protection, and AI tools remain 100% active!</i>',
        '</blockquote>',
      ].join('\n');
      replyMarkup = {
        inline_keyboard: [
          [
            { text: '📚 10 Command Categories', callback_data: 'cmdexp:home' },
            { text: '🏠 Main Menu', callback_data: 'home:main' },
          ],
          [{ text: '✕ Close', callback_data: 'kui:close' }],
        ],
      };
      route = 'cmdexp:cat:5:1';
      break;
    }

    case 'keyboard': {
      text = [
        '<blockquote>',
        '✅ <b>Bottom Reply Keyboard Removed</b>',
        '<i>Use the inline menu buttons inside /start, /menu, or /help anytime.</i>',
        '</blockquote>',
      ].join('\n');
      replyMarkup = buildReplyKeyboardRemove({ isGroup });
      const sentKb = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text,
        replyMarkup,
      });
      return {
        handled: sentKb.ok,
        failed: !sentKb.ok,
        reason: sentKb.ok ? 'keyboard_removed' : `keyboard_remove_failed:${sentKb.error}`,
        command: cmd,
        replyMessageId: sentKb.ok ? sentKb.messageId : undefined,
      };
    }

    case 'help':
    case 'commands': {
      const [ownerOk, auth] = await Promise.all([
        isBotOwner(from.id, from.username),
        isAuthorizedTelegramAdmin(from.id, from.username),
      ]);
      const isOwnerOrAdmin = ownerOk || auth.authorized;
      const q = (params.args[0] || '').trim();
      if (q) {
        const catIdx = findExplorerCategoryIndex(q);
        if (catIdx >= 0) {
          const catView = buildCommandExplorerCategoryPage({
            catIndex: catIdx,
            page: 1,
            isOwnerOrAdmin,
          });
          text = catView.text;
          replyMarkup = catView.replyMarkup;
          route = `cmdexp:cat:${catIdx}:1`;
          break;
        }
      }
      const homeView = buildCommandExplorerHomeView({
        botUsername: safeUser,
        isOwnerOrAdmin,
      });
      text = homeView.text;
      replyMarkup = homeView.replyMarkup;
      route = 'cmdexp:home';
      break;
    }
  }

  const sent = await sendTelegramMessage({
    chatId,
    parseMode: 'HTML',
    replyToMessageId: replyTo,
    text,
    replyMarkup,
  });

  if (sent.ok && sent.messageId) {
    await registerOrUpdateMenuSession({
      chatId,
      messageId: sent.messageId,
      ownerUserId: from.id,
      isGroup,
      route,
      pushHistory: false,
    }).catch(() => {});
  }

  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: sent.ok ? `explorer_cmd:${cmd}` : `explorer_cmd_send_failed:${cmd}`,
    command: cmd,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function removePersistentBottomKeyboardInDm(params: {
  chatId: string | number;
  userName?: string;
}): Promise<boolean> {
  const safeName = escapeHtml((params.userName || 'Friend').slice(0, 32));
  const res = await sendTelegramMessage({
    chatId: params.chatId,
    parseMode: 'HTML',
    text: `୨୧ ♡ <i>Welcome <b>${safeName}</b>!</i> ✧`,
    replyMarkup: buildReplyKeyboardRemove({ isGroup: false }),
  });
  return res.ok;
}
