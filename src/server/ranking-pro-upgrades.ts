/**
 * KRISH GROUP RANKING PRO — Real-Time Ranking System Upgrades
 *
 * 1. /rankboost (/doublexp, /xpboost) — Group Happy Hour XP/Ranking multiplier (1.5x–5x)
 * 2. /tier & /tiers                    — Member Rank Tier progression card, ladder & promotion alerts
 * 3. /rankpulse                        — Live Group Ranking velocity, yesterday delta & top movers
 * 4. /givepoints & /takepoints         — [Admin] Adjust member group ranking points with audit log
 * 5. /rankduel                         — Head-to-head ranking stats comparison between two members
 * 6. /ranksetup                        — [Admin] Interactive Ranking Control Center in Telegram
 *
 * Zero fake/mock/demo data — backed directly by Cloud SQL PostgreSQL tables.
 */

import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityEvents,
  auditLogs,
  dailyScores,
  groupMembers,
  groups,
  groupUserStats,
  systemSettings,
  telegramUsers,
  tgUserProfiles,
} from '../db/schema.ts';
import { escapeHtml, getPeriodKeysUtc } from './bot-leaderboard.ts';
import { formatBotCard, formatKawaiiCard } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import { getOrCreateGroupSettings, updateGroupSettings } from './platform.ts';
import {
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  editTelegramMessageText,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';

export const RANKING_PRO_UPGRADE_COMMANDS = new Set<string>([
  'rankboost',
  'doublexp',
  'xpboost',
  'tier',
  'tiers',
  'rankpulse',
  'givepoints',
  'takepoints',
  'rankduel',
  'ranksetup',
]);

// ============================================================
// TIER LADDER DEFINITIONS (DETERMINISTIC & REAL-POINTS BASED)
// ============================================================

export interface RankTierInfo {
  index: number;
  name: string;
  badge: string;
  minPoints: number;
}

export const RANK_TIERS: readonly RankTierInfo[] = [
  { index: 0, name: 'Bronze', badge: '🥉', minPoints: 0 },
  { index: 1, name: 'Silver', badge: '🥈', minPoints: 50 },
  { index: 2, name: 'Gold', badge: '🥇', minPoints: 200 },
  { index: 3, name: 'Platinum', badge: '💠', minPoints: 500 },
  { index: 4, name: 'Diamond', badge: '💎', minPoints: 1200 },
  { index: 5, name: 'Master', badge: '🔥', minPoints: 2500 },
  { index: 6, name: 'Grandmaster', badge: '👑', minPoints: 5000 },
  { index: 7, name: 'Mythic', badge: '🌟', minPoints: 10000 },
];

export function getRankTierForPoints(points: number): {
  current: RankTierInfo;
  next: RankTierInfo | null;
  progressPct: number;
  pointsToNext: number;
} {
  const safePts = Math.max(0, Math.floor(points));
  let current = RANK_TIERS[0];
  for (const tier of RANK_TIERS) {
    if (safePts >= tier.minPoints) {
      current = tier;
    } else {
      break;
    }
  }
  const next = RANK_TIERS[current.index + 1] ?? null;
  if (!next) {
    return { current, next: null, progressPct: 100, pointsToNext: 0 };
  }
  const span = Math.max(1, next.minPoints - current.minPoints);
  const gained = safePts - current.minPoints;
  const progressPct = Math.max(0, Math.min(100, Math.round((gained / span) * 100)));
  const pointsToNext = Math.max(0, next.minPoints - safePts);
  return { current, next, progressPct, pointsToNext };
}

function progressBar(pct: number, width = 10): string {
  const filled = Math.max(0, Math.min(width, Math.round((pct / 100) * width)));
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
}

// ============================================================
// BOOST & TIER-UP CONFIG PERSISTENCE (IN-MEMORY + POSTGRES)
// ============================================================

export interface RankBoostConfig {
  enabled: boolean;
  multiplier: number; // 1.0 | 1.5 | 2 | 3 | 5
  expiresAtMs: number;
  activatedByName: string;
  updatedAt: string;
}

export interface TierNotifyConfig {
  tierAlertsEnabled: boolean;
  updatedAt: string;
}

const BOOST_PREFIX = 'rank_boost_cfg:';
const TIER_NOTIFY_PREFIX = 'rank_tier_notify:';
const CACHE_TTL_MS = 12_000;

const boostCache = new Map<string, { cfg: RankBoostConfig; expiresAt: number }>();
const tierNotifyCache = new Map<string, { cfg: TierNotifyConfig; expiresAt: number }>();

export async function getActiveRankBoost(chatId: string): Promise<{
  active: boolean;
  multiplier: number;
  remainingMinutes: number;
  config: RankBoostConfig;
}> {
  const cleanId = String(chatId).trim();
  const cached = boostCache.get(cleanId);
  let cfg: RankBoostConfig;

  if (cached && cached.expiresAt > Date.now()) {
    cfg = cached.cfg;
  } else {
    try {
      const [row] = await db
        .select({ value: systemSettings.settingValue })
        .from(systemSettings)
        .where(eq(systemSettings.settingKey, `${BOOST_PREFIX}${cleanId}`))
        .limit(1);
      const v = row?.value as Partial<RankBoostConfig> | undefined;
      cfg = {
        enabled: Boolean(v?.enabled),
        multiplier:
          typeof v?.multiplier === 'number' && v.multiplier >= 1 && v.multiplier <= 5
            ? v.multiplier
            : 1,
        expiresAtMs: typeof v?.expiresAtMs === 'number' ? v.expiresAtMs : 0,
        activatedByName: typeof v?.activatedByName === 'string' ? v.activatedByName : 'Admin',
        updatedAt: typeof v?.updatedAt === 'string' ? v.updatedAt : new Date().toISOString(),
      };
    } catch {
      cfg = {
        enabled: false,
        multiplier: 1,
        expiresAtMs: 0,
        activatedByName: 'Admin',
        updatedAt: new Date().toISOString(),
      };
    }
    boostCache.set(cleanId, { cfg, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  const now = Date.now();
  const isActive = cfg.enabled && cfg.multiplier > 1 && cfg.expiresAtMs > now;
  return {
    active: isActive,
    multiplier: isActive ? cfg.multiplier : 1,
    remainingMinutes: isActive ? Math.max(1, Math.ceil((cfg.expiresAtMs - now) / 60_000)) : 0,
    config: cfg,
  };
}

export async function saveRankBoostConfig(
  chatId: string,
  params: { multiplier: number; durationMinutes: number; activatedByName: string }
): Promise<RankBoostConfig> {
  const cleanId = String(chatId).trim();
  const safeMult = Math.max(1, Math.min(5, Number(params.multiplier) || 1));
  const safeMins = Math.max(0, Math.min(1440, Math.round(params.durationMinutes || 0)));
  const enabled = safeMult > 1 && safeMins > 0;

  const cfg: RankBoostConfig = {
    enabled,
    multiplier: enabled ? safeMult : 1,
    expiresAtMs: enabled ? Date.now() + safeMins * 60_000 : 0,
    activatedByName: params.activatedByName.slice(0, 64),
    updatedAt: new Date().toISOString(),
  };

  await db
    .insert(systemSettings)
    .values({
      settingKey: `${BOOST_PREFIX}${cleanId}`,
      settingValue: cfg,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: cfg, updatedAt: new Date() },
    });

  boostCache.set(cleanId, { cfg, expiresAt: Date.now() + CACHE_TTL_MS });
  return cfg;
}

export async function getTierNotifyConfig(chatId: string): Promise<TierNotifyConfig> {
  const cleanId = String(chatId).trim();
  const cached = tierNotifyCache.get(cleanId);
  if (cached && cached.expiresAt > Date.now()) return cached.cfg;
  try {
    const [row] = await db
      .select({ value: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, `${TIER_NOTIFY_PREFIX}${cleanId}`))
      .limit(1);
    const v = row?.value as Partial<TierNotifyConfig> | undefined;
    const cfg: TierNotifyConfig = {
      tierAlertsEnabled: v?.tierAlertsEnabled !== false,
      updatedAt: typeof v?.updatedAt === 'string' ? v.updatedAt : new Date().toISOString(),
    };
    tierNotifyCache.set(cleanId, { cfg, expiresAt: Date.now() + CACHE_TTL_MS });
    return cfg;
  } catch {
    return { tierAlertsEnabled: true, updatedAt: new Date().toISOString() };
  }
}

export async function saveTierNotifyConfig(
  chatId: string,
  tierAlertsEnabled: boolean
): Promise<TierNotifyConfig> {
  const cleanId = String(chatId).trim();
  const cfg: TierNotifyConfig = {
    tierAlertsEnabled,
    updatedAt: new Date().toISOString(),
  };
  await db
    .insert(systemSettings)
    .values({
      settingKey: `${TIER_NOTIFY_PREFIX}${cleanId}`,
      settingValue: cfg,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: cfg, updatedAt: new Date() },
    });
  tierNotifyCache.set(cleanId, { cfg, expiresAt: Date.now() + CACHE_TTL_MS });
  return cfg;
}

export async function maybeNotifyTierPromotion(params: {
  telegramChatId: string;
  userId: string;
  displayName: string;
  previousPoints: number;
  newPoints: number;
}): Promise<boolean> {
  if (params.newPoints <= params.previousPoints) return false;
  const oldTier = getRankTierForPoints(params.previousPoints).current;
  const nextEval = getRankTierForPoints(params.newPoints);
  if (nextEval.current.index <= oldTier.index) return false;

  const notifyCfg = await getTierNotifyConfig(params.telegramChatId);
  if (!notifyCfg.tierAlertsEnabled) return false;

  const nextLine = nextEval.next
    ? `Next Tier: <b>${nextEval.next.badge} ${nextEval.next.name}</b> (${nextEval.pointsToNext.toLocaleString()} pts needed)`
    : 'Maximum Mythic Tier Achieved!';

  const sent = await sendTelegramMessage({
    chatId: params.telegramChatId,
    parseMode: 'HTML',
    text: formatBotCard({
      theme: 'ranking',
      title: 'RANK TIER PROMOTION',
      statusBadge: `${nextEval.current.badge} ${nextEval.current.name.toUpperCase()}`,
      lines: [
        `🎉 <b>${escapeHtml(params.displayName)}</b> ranked up from ${oldTier.badge} <b>${oldTier.name}</b> → ${nextEval.current.badge} <b>${nextEval.current.name}</b>!`,
        `Total Group Points: <b>${params.newPoints.toLocaleString()} pts</b>`,
        nextLine,
      ],
      footer: 'Check anytime: /tier · Admin toggle: /tier notify off',
    }),
  }).catch(() => null);

  if (sent && sent.ok && sent.messageId) {
    setTimeout(() => {
      void deleteTelegramMessage({
        chatId: params.telegramChatId,
        messageId: sent.messageId,
      }).catch(() => {});
    }, 15_000).unref?.();
    return true;
  }
  return false;
}

// ============================================================
// HELPERS: ADMIN CHECK, GROUP LOOKUP & TARGET RESOLUTION
// ============================================================

async function isRankingAdmin(params: {
  chatId: string;
  userId?: number;
  username?: string;
  senderChatId?: number;
}): Promise<boolean> {
  if (!params.userId) return false;
  if (
    params.userId === 1087968824 &&
    params.senderChatId &&
    String(params.senderChatId) === params.chatId
  ) {
    return true;
  }
  if (await isBotOwner(params.userId, params.username).catch(() => false)) return true;
  const plat = await isAuthorizedTelegramAdmin(String(params.userId), params.username).catch(() => ({
    authorized: false,
  }));
  if (plat.authorized) return true;
  const tg = await isTelegramChatAdministrator(params.chatId, params.userId).catch(() => ({
    isAdmin: false,
  }));
  return tg.isAdmin === true;
}

async function resolveGroupRow(
  chatId: string,
  chatTitle?: string,
  chatUsername?: string
): Promise<typeof groups.$inferSelect> {
  const [existing] = await db
    .select()
    .from(groups)
    .where(eq(groups.telegramChatId, chatId))
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(groups)
    .values({
      telegramChatId: chatId,
      title: chatTitle || 'Telegram Group',
      username: chatUsername ?? null,
      chatType: 'supergroup',
      isActive: true,
      rankingEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: groups.telegramChatId,
      set: { updatedAt: new Date() },
    })
    .returning();
  return created;
}

async function resolveTargetMember(
  groupId: number,
  message: BroadcastCommandMessage,
  rawToken?: string
): Promise<{ userId: string | null; label: string; username: string | null }> {
  const rFrom = message.reply_to_message?.from;
  if (rFrom?.id) {
    return {
      userId: String(rFrom.id),
      label: rFrom.first_name || rFrom.username || String(rFrom.id),
      username: rFrom.username || null,
    };
  }

  const tok = (rawToken || '').trim();
  if (/^\d{4,20}$/.test(tok)) {
    const [stat] = await db
      .select({ firstName: groupUserStats.firstName, username: groupUserStats.username })
      .from(groupUserStats)
      .where(and(eq(groupUserStats.groupId, groupId), eq(groupUserStats.telegramUserId, tok)))
      .limit(1);
    return {
      userId: tok,
      label: stat?.firstName || (stat?.username ? `@${stat.username}` : `User ${tok}`),
      username: stat?.username || null,
    };
  }

  if (tok.startsWith('@') && tok.length > 2) {
    const uname = tok.slice(1).toLowerCase();
    const [stat] = await db
      .select({
        uid: groupUserStats.telegramUserId,
        firstName: groupUserStats.firstName,
        username: groupUserStats.username,
      })
      .from(groupUserStats)
      .where(and(eq(groupUserStats.groupId, groupId), sql`LOWER(${groupUserStats.username}) = ${uname}`))
      .limit(1);
    if (stat) return { userId: stat.uid, label: stat.firstName || tok, username: stat.username };

    const [gm] = await db
      .select({
        uid: groupMembers.telegramUserId,
        firstName: groupMembers.firstName,
        username: groupMembers.username,
      })
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, groupId), sql`LOWER(${groupMembers.username}) = ${uname}`))
      .limit(1);
    if (gm) return { userId: gm.uid, label: gm.firstName || tok, username: gm.username };

    const [tu] = await db
      .select({
        uid: telegramUsers.telegramUserId,
        firstName: telegramUsers.firstName,
        username: telegramUsers.username,
      })
      .from(telegramUsers)
      .where(sql`LOWER(${telegramUsers.username}) = ${uname}`)
      .limit(1);
    if (tu) return { userId: tu.uid, label: tu.firstName || tok, username: tu.username };

    const [tp] = await db
      .select({
        uid: tgUserProfiles.telegramUserId,
        firstName: tgUserProfiles.firstName,
        username: tgUserProfiles.username,
      })
      .from(tgUserProfiles)
      .where(sql`LOWER(${tgUserProfiles.username}) = ${uname}`)
      .limit(1);
    if (tp) return { userId: tp.uid, label: tp.firstName || tok, username: tp.username };

    return { userId: null, label: tok, username: null };
  }

  return { userId: null, label: '', username: null };
}

function parseDurationMinutesToken(raw?: string): number | null {
  const s = (raw || '').trim().toLowerCase();
  const m = s.match(/^(\d{1,4})(m|min|mins|h|hr|hrs|d)?$/);
  if (!m) return null;
  const val = Number(m[1]);
  const unit = m[2] || 'm';
  if (!Number.isFinite(val) || val <= 0) return null;
  const mins = unit.startsWith('d') ? val * 1440 : unit.startsWith('h') ? val * 60 : val;
  return Math.max(5, Math.min(1440, mins));
}

function parseMultiplierToken(raw?: string): number | null {
  const s = (raw || '').trim().toLowerCase().replace(/x$/, '');
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  if (n >= 1.5 && n <= 5) return Number(n.toFixed(1));
  return null;
}

// ============================================================
// CARD BUILDERS
// ============================================================

async function buildRankBoostCard(chatId: string): Promise<{
  text: string;
  replyMarkup: Record<string, unknown>;
}> {
  const boost = await getActiveRankBoost(chatId);
  const statusLine = boost.active
    ? `Active Boost: <b>🔥 ${boost.multiplier}x MULTIPLIER</b> (${boost.remainingMinutes}m left)`
    : 'Active Boost: <b>⚪ Normal 1x</b> (Inactive)';

  const text = formatBotCard({
    theme: 'ranking',
    title: 'XP & RANKING HAPPY HOUR',
    statusBadge: boost.active ? `${boost.multiplier}x LIVE` : '1x NORMAL',
    lines: [
      statusLine,
      boost.active ? `Activated By: <b>${escapeHtml(boost.config.activatedByName)}</b>` : null,
      'While active, every accepted group message earns multiplied group & member ranking points!',
      'Commands: <code>/rankboost 2x 30m</code> · <code>/rankboost 3x 1h</code> · <code>/rankboost off</code>',
    ],
    footer: 'Group Admins can toggle quick presets below.',
  });

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '🔥 2x · 30m', callback_data: 'rbst:set:2:30' },
          { text: '⚡ 3x · 1h', callback_data: 'rbst:set:3:60' },
          { text: '💥 5x · 30m', callback_data: 'rbst:set:5:30' },
        ],
        [
          { text: '🔴 Turn Off (1x)', callback_data: 'rbst:off' },
          { text: '🔄 Refresh', callback_data: 'rbst:status' },
        ],
      ],
    },
  };
}

async function buildTierProfileCard(params: {
  groupId: number;
  chatId: string;
  targetUserId: string;
  targetName: string;
  showLadder?: boolean;
}): Promise<{ text: string; replyMarkup: Record<string, unknown> }> {
  const [stat] = await db
    .select()
    .from(groupUserStats)
    .where(
      and(
        eq(groupUserStats.groupId, params.groupId),
        eq(groupUserStats.telegramUserId, params.targetUserId)
      )
    )
    .limit(1);

  const pts = stat?.rankingPoints ?? 0;
  const msgs = stat?.messagesCount ?? 0;
  const gamePts = stat?.gamePoints ?? 0;
  const tier = getRankTierForPoints(pts);

  const [rankRow] = await db
    .select({ higher: sql<number>`count(*)::int` })
    .from(groupUserStats)
    .where(
      and(
        eq(groupUserStats.groupId, params.groupId),
        sql`${groupUserStats.rankingPoints} > ${pts}`
      )
    );
  const rankPos = (rankRow?.higher ?? 0) + 1;

  const [boost, notifyCfg] = await Promise.all([
    getActiveRankBoost(params.chatId),
    getTierNotifyConfig(params.chatId),
  ]);

  const lines: string[] = [
    `Member: <b>${escapeHtml(stat?.firstName || params.targetName)}</b> · Rank: <b>#${rankPos}</b>`,
    `Current Tier: <b>${tier.current.badge} ${tier.current.name}</b>`,
    `Ranking Points: <b>${pts.toLocaleString()} pts</b> · Messages: <b>${msgs.toLocaleString()}</b>`,
    `Game Points: <b>${gamePts.toLocaleString()}</b> · Boost: <b>${boost.active ? `🔥 ${boost.multiplier}x` : '1x'}</b>`,
  ];

  if (tier.next) {
    lines.push(
      `Next Tier: <b>${tier.next.badge} ${tier.next.name}</b> (<code>${progressBar(tier.progressPct)}</code> ${tier.progressPct}%)`
    );
    lines.push(`Needed: <b>${tier.pointsToNext.toLocaleString()} pts</b> remaining`);
  } else {
    lines.push('<b>🌟 Top Mythic Tier Reached!</b>');
  }

  if (params.showLadder) {
    lines.push('<b>All Group Rank Tiers:</b>');
    lines.push(
      RANK_TIERS.map((t) => `${t.badge} <b>${t.name}</b> (${t.minPoints.toLocaleString()}+)`).join(' · ')
    );
  }

  lines.push(`Tier-Up Alerts: <b>${notifyCfg.tierAlertsEnabled ? '🟢 ON' : '🔴 OFF'}</b>`);

  return {
    text: formatBotCard({
      theme: 'ranking',
      title: 'MEMBER RANK TIER',
      statusBadge: `${tier.current.badge} ${tier.current.name.toUpperCase()}`,
      lines,
      footer: 'Reply /tier to inspect anyone · /tier ladder',
    }),
    replyMarkup: {
      inline_keyboard: [
        [
          {
            text: params.showLadder ? '👤 My Tier Card' : '📜 View Full Ladder',
            callback_data: params.showLadder
              ? `rtier:me:${params.targetUserId}`
              : `rtier:ladder:${params.targetUserId}`,
          },
          { text: '🔄 Refresh', callback_data: `rtier:me:${params.targetUserId}` },
        ],
        [
          {
            text: notifyCfg.tierAlertsEnabled ? '🔕 Disable Tier Alerts' : '🔔 Enable Tier Alerts',
            callback_data: `rtier:notify:${notifyCfg.tierAlertsEnabled ? 'off' : 'on'}:${params.targetUserId}`,
          },
        ],
      ],
    },
  };
}

async function buildRankDuelCard(params: {
  groupId: number;
  uidA: string;
  nameA: string;
  uidB: string;
  nameB: string;
}): Promise<{ text: string; replyMarkup: Record<string, unknown> }> {
  const rows = await db
    .select()
    .from(groupUserStats)
    .where(
      and(
        eq(groupUserStats.groupId, params.groupId),
        sql`${groupUserStats.telegramUserId} IN (${params.uidA}, ${params.uidB})`
      )
    );
  const a = rows.find((r) => r.telegramUserId === params.uidA);
  const b = rows.find((r) => r.telegramUserId === params.uidB);

  const ptsA = a?.rankingPoints ?? 0;
  const ptsB = b?.rankingPoints ?? 0;
  const tierA = getRankTierForPoints(ptsA).current;
  const tierB = getRankTierForPoints(ptsB).current;
  const labelA = a?.firstName || params.nameA || `User ${params.uidA}`;
  const labelB = b?.firstName || params.nameB || `User ${params.uidB}`;

  const total = Math.max(1, ptsA + ptsB);
  const pctA = Math.round((ptsA / total) * 100);
  const diff = Math.abs(ptsA - ptsB);
  const leader =
    ptsA > ptsB
      ? `🏆 Leader: <b>${escapeHtml(labelA)}</b> (+${diff.toLocaleString()} pts ahead)`
      : ptsB > ptsA
        ? `🏆 Leader: <b>${escapeHtml(labelB)}</b> (+${diff.toLocaleString()} pts ahead)`
        : '🤝 Dead Tie!';

  return {
    text: formatBotCard({
      theme: 'ranking',
      title: 'HEAD-TO-HEAD RANK DUEL',
      statusBadge: 'DUEL',
      lines: [
        `⚔️ <b>${escapeHtml(labelA)}</b> (${tierA.badge} ${tierA.name})`,
        `   Points: <b>${ptsA.toLocaleString()}</b> · Msgs: <b>${(a?.messagesCount ?? 0).toLocaleString()}</b> · Wins: <b>${a?.gamesWon ?? 0}</b>`,
        `🛡️ <b>${escapeHtml(labelB)}</b> (${tierB.badge} ${tierB.name})`,
        `   Points: <b>${ptsB.toLocaleString()}</b> · Msgs: <b>${(b?.messagesCount ?? 0).toLocaleString()}</b> · Wins: <b>${b?.gamesWon ?? 0}</b>`,
        `<code>${progressBar(pctA)}</code> (${pctA}% vs ${100 - pctA}%)`,
        leader,
      ],
      footer: 'Reply /rankduel to any member to challenge them!',
    }),
    replyMarkup: {
      inline_keyboard: [
        [
          {
            text: '🔄 Refresh Duel Stats',
            callback_data: `rduel:refresh:${params.uidA}:${params.uidB}`,
          },
        ],
      ],
    },
  };
}

async function buildRankSetupCard(group: typeof groups.$inferSelect): Promise<{
  text: string;
  replyMarkup: Record<string, unknown>;
}> {
  const [settings, notifyCfg, boost] = await Promise.all([
    getOrCreateGroupSettings(group.id),
    getTierNotifyConfig(group.telegramChatId),
    getActiveRankBoost(group.telegramChatId),
  ]);

  const text = formatBotCard({
    theme: 'ranking',
    title: 'RANKING CONTROL CENTER',
    statusBadge: settings.rankingEnabled ? 'ACTIVE' : 'PAUSED',
    lines: [
      `Group Ranking: <b>${settings.rankingEnabled ? '🟢 ENABLED' : '🔴 PAUSED'}</b>`,
      `Anti-Spam Shield: <b>${settings.antiSpamEnabled ? '🛡️ ON' : '⚪ OFF'}</b>`,
      `Tier-Up Alerts: <b>${notifyCfg.tierAlertsEnabled ? '🔔 ON' : '🔕 OFF'}</b>`,
      `Points Per Message: <b>${settings.pointsPerMessage} pt</b>`,
      `XP Boost Multiplier: <b>${boost.active ? `🔥 ${boost.multiplier}x (${boost.remainingMinutes}m)` : '1x Normal'}</b>`,
    ],
    footer: 'Group Admins can configure everything live below.',
  });

  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        [
          {
            text: settings.rankingEnabled ? '🔴 Pause Ranking' : '🟢 Enable Ranking',
            callback_data: `rset:rank:${settings.rankingEnabled ? 'off' : 'on'}`,
          },
          {
            text: settings.antiSpamEnabled ? '🛡️ Anti-Spam: ON' : '⚠️ Anti-Spam: OFF',
            callback_data: `rset:spam:${settings.antiSpamEnabled ? 'off' : 'on'}`,
          },
        ],
        [
          {
            text: notifyCfg.tierAlertsEnabled ? '🔔 Tier Alerts: ON' : '🔕 Tier Alerts: OFF',
            callback_data: `rset:tier:${notifyCfg.tierAlertsEnabled ? 'off' : 'on'}`,
          },
          {
            text: boost.active ? `🔥 ${boost.multiplier}x Active` : '🔥 Start 2x (30m)',
            callback_data: boost.active ? 'rbst:status' : 'rbst:set:2:30',
          },
        ],
        [
          { text: '1pt', callback_data: 'rset:ppm:1' },
          { text: '2pt', callback_data: 'rset:ppm:2' },
          { text: '3pt', callback_data: 'rset:ppm:3' },
          { text: '5pt', callback_data: 'rset:ppm:5' },
        ],
        [{ text: '🔄 Refresh Panel', callback_data: 'rset:refresh' }],
      ],
    },
  };
}

// ============================================================
// MAIN COMMAND ROUTER
// ============================================================

export async function handleRankingProUpgradeCommand(params: {
  command: string;
  args: string[];
  rawArgsText: string;
  message: BroadcastCommandMessage;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const chatId = String(params.message.chat.id);
  const replyToId = params.message.message_id;
  const from = params.message.from;
  const fromId = from?.id;
  const fromUid = fromId ? String(fromId) : '';
  const fromName = from?.first_name || from?.username || 'Member';
  const isGroup =
    params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';

  if (!isGroup) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'ranking',
        title: 'GROUP RANKING PRO',
        statusBadge: 'GROUP ONLY',
        lines: [`Run <code>/${escapeHtml(params.command)}</code> inside a Telegram group.`],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: `${params.command}_group_only`,
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const group = await resolveGroupRow(chatId, params.message.chat.title, params.message.chat.username);
  const sub = (params.args[0] || '').toLowerCase();
  const arg1 = (params.args[1] || '').toLowerCase();

  // --- 1. /rankboost | /doublexp | /xpboost ---
  if (params.command === 'rankboost' || params.command === 'doublexp' || params.command === 'xpboost') {
    const wantsChange = params.args.length > 0 && sub !== 'status';
    if (wantsChange) {
      const adminOk = await isRankingAdmin({
        chatId,
        userId: fromId,
        username: from?.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!adminOk) {
        const sent = await sendTelegramMessage({
          chatId,
          replyToMessageId: replyToId,
          parseMode: 'HTML',
          text: formatKawaiiCard({
            theme: 'error',
            title: 'ADMIN ONLY',
            statusBadge: 'RESTRICTED',
            lines: ['Only Group Admins can activate or stop Ranking XP Boosts.'],
          }),
        });
        return {
          handled: sent.ok,
          failed: !sent.ok,
          reason: 'rankboost_admin_only',
          command: params.command,
          replyMessageId: sent.ok ? sent.messageId : undefined,
        };
      }

      if (sub === 'off' || sub === 'stop' || sub === 'disable' || sub === '1x') {
        await saveRankBoostConfig(chatId, { multiplier: 1, durationMinutes: 0, activatedByName: fromName });
      } else if (sub === 'on') {
        await saveRankBoostConfig(chatId, { multiplier: 2, durationMinutes: 30, activatedByName: fromName });
      } else {
        const mult = parseMultiplierToken(params.args[0]) ?? 2;
        const mins =
          parseDurationMinutesToken(params.args[1]) ??
          (parseMultiplierToken(params.args[0]) === null ? parseDurationMinutesToken(params.args[0]) : null) ??
          30;
        await saveRankBoostConfig(chatId, {
          multiplier: mult,
          durationMinutes: mins,
          activatedByName: fromName,
        });
      }
    }

    const card = await buildRankBoostCard(chatId);
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: card.text,
      replyMarkup: card.replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: wantsChange ? 'rankboost_updated' : 'rankboost_view',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // --- 2. /tier | /tiers ---
  if (params.command === 'tier' || params.command === 'tiers') {
    if (sub === 'notify' || sub === 'alerts') {
      const adminOk = await isRankingAdmin({
        chatId,
        userId: fromId,
        username: from?.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!adminOk) {
        const sent = await sendTelegramMessage({
          chatId,
          replyToMessageId: replyToId,
          parseMode: 'HTML',
          text: formatKawaiiCard({
            theme: 'error',
            title: 'ADMIN ONLY',
            statusBadge: 'RESTRICTED',
            lines: ['Only Group Admins can toggle tier promotion announcements.'],
          }),
        });
        return {
          handled: sent.ok,
          failed: !sent.ok,
          reason: 'tier_admin_only',
          command: params.command,
          replyMessageId: sent.ok ? sent.messageId : undefined,
        };
      }
      const nextOn = arg1 !== 'off' && arg1 !== 'disable';
      await saveTierNotifyConfig(chatId, nextOn);
    }

    const showLadder = params.command === 'tiers' || sub === 'ladder' || sub === 'all';
    const target = !showLadder && sub !== 'notify' && sub !== 'alerts'
      ? await resolveTargetMember(group.id, params.message, params.args[0])
      : { userId: null, label: '', username: null };

    const targetUid = target.userId || fromUid;
    const targetLabel = target.userId ? target.label : fromName;

    const card = await buildTierProfileCard({
      groupId: group.id,
      chatId,
      targetUserId: targetUid,
      targetName: targetLabel,
      showLadder,
    });
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: card.text,
      replyMarkup: card.replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: showLadder ? 'tiers_ladder' : 'tier_profile',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // --- 3. /rankpulse ---
  if (params.command === 'rankpulse') {
    const now = new Date();
    const todayPeriods = getPeriodKeysUtc(now);
    const yesterdayDate = getPeriodKeysUtc(new Date(now.getTime() - 86_400_000)).scoreDate;

    const [todayRow, yestRow, topMembersToday, spamRes, boost] = await Promise.all([
      db
        .select()
        .from(dailyScores)
        .where(and(eq(dailyScores.groupId, group.id), eq(dailyScores.scoreDate, todayPeriods.scoreDate)))
        .limit(1)
        .then((r) => r[0]),
      db
        .select()
        .from(dailyScores)
        .where(and(eq(dailyScores.groupId, group.id), eq(dailyScores.scoreDate, yesterdayDate)))
        .limit(1)
        .then((r) => r[0]),
      db
        .select({
          firstName: groupUserStats.firstName,
          rankingPoints: groupUserStats.rankingPoints,
          messagesCount: groupUserStats.messagesCount,
        })
        .from(groupUserStats)
        .where(eq(groupUserStats.groupId, group.id))
        .orderBy(desc(groupUserStats.rankingPoints), desc(groupUserStats.messagesCount))
        .limit(3),
      db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(activityEvents)
        .where(
          and(
            eq(activityEvents.groupId, group.id),
            eq(activityEvents.eventDate, todayPeriods.scoreDate),
            eq(activityEvents.isAccepted, false)
          )
        )
        .then((r) => r[0]?.cnt ?? 0),
      getActiveRankBoost(chatId),
    ]);

    const tScore = Number(todayRow?.totalScore ?? 0);
    const yScore = Number(yestRow?.totalScore ?? 0);
    const deltaPct =
      yScore > 0 ? Math.round(((tScore - yScore) / yScore) * 100) : tScore > 0 ? 100 : 0;
    const trendBadge =
      deltaPct > 0 ? `📈 +${deltaPct}% vs yesterday` : deltaPct < 0 ? `📉 ${deltaPct}% vs yesterday` : '➖ Even vs yesterday';

    const lines: string[] = [
      `Group: <b>${escapeHtml(group.title)}</b> · Global Rank: <b>${group.allTimeRank ? `#${group.allTimeRank}` : 'Unranked'}</b>`,
      `Today Score: <b>${Math.round(tScore).toLocaleString()} pts</b> (${trendBadge})`,
      `Today Messages: <b>${todayRow?.messageCount ?? 0}</b> · Active Members: <b>${todayRow?.activeParticipants ?? 0}</b>`,
      `Spam Filtered Today: <b>${spamRes}</b> · Boost: <b>${boost.active ? `🔥 ${boost.multiplier}x` : '1x'}</b>`,
    ];

    if (topMembersToday.length > 0) {
      lines.push('<b>Top Group Scorers:</b>');
      topMembersToday.forEach((m, i) => {
        const tier = getRankTierForPoints(m.rankingPoints).current;
        lines.push(
          `${i + 1}. ${tier.badge} <b>${escapeHtml(m.firstName)}</b> — ${m.rankingPoints.toLocaleString()} pts (${m.messagesCount} msgs)`
        );
      });
    }

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'ranking',
        title: 'LIVE RANKING PULSE',
        statusBadge: 'ANALYTICS',
        lines,
        footer: 'Real-time metrics from PostgreSQL activity & daily scores.',
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'rankpulse_ok',
      command: 'rankpulse',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // --- 4. /givepoints | /takepoints ---
  if (params.command === 'givepoints' || params.command === 'takepoints') {
    const adminOk = await isRankingAdmin({
      chatId,
      userId: fromId,
      username: from?.username,
      senderChatId: params.message.sender_chat?.id,
    });
    if (!adminOk) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'error',
          title: 'ADMIN ONLY',
          statusBadge: 'RESTRICTED',
          lines: ['Only Group Admins can give or deduct group ranking points.'],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: `${params.command}_admin_only`,
        command: params.command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    // Parse amount + optional target token cleanly in either order: /givepoints 50 @user OR /givepoints @user 50
    let amount = 0;
    let targetToken = '';
    for (const a of params.args) {
      if (!amount && /^\d{1,5}$/.test(a)) {
        amount = Number(a);
      } else if (!targetToken) {
        targetToken = a;
      }
    }
    const target = await resolveTargetMember(group.id, params.message, targetToken);

    if (!target.userId || !Number.isInteger(amount) || amount <= 0 || amount > 10_000) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'ranking',
          title: params.command === 'givepoints' ? 'GIVE RANKING POINTS' : 'TAKE RANKING POINTS',
          statusBadge: 'USAGE',
          lines: [
            `Usage: <code>/${params.command} &lt;1-10000&gt;</code> (reply to member or pass @username / ID)`,
            `Example: <code>/${params.command} 50 @username</code>`,
          ],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: `${params.command}_usage`,
        command: params.command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const isGive = params.command === 'givepoints';
    const [existingStat] = await db
      .select()
      .from(groupUserStats)
      .where(
        and(
          eq(groupUserStats.groupId, group.id),
          eq(groupUserStats.telegramUserId, target.userId)
        )
      )
      .limit(1);

    const prevPts = existingStat?.rankingPoints ?? 0;
    const newPts = isGive ? prevPts + amount : Math.max(0, prevPts - amount);

    await db
      .insert(groupUserStats)
      .values({
        groupId: group.id,
        telegramChatId: chatId,
        telegramUserId: target.userId,
        username: target.username,
        firstName: target.label.slice(0, 120),
        rankingPoints: newPts,
        gamePoints: 0,
        gamesPlayed: 0,
        gamesWon: 0,
        gamesLost: 0,
        messagesCount: 0,
        lastActiveAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [groupUserStats.groupId, groupUserStats.telegramUserId],
        set: {
          rankingPoints: newPts,
          updatedAt: new Date(),
        },
      });

    await db
      .insert(auditLogs)
      .values({
        actorUid: null,
        actorEmail: null,
        action: params.command,
        targetType: 'group_user_stats',
        targetId: `${chatId}:${target.userId}`,
        status: 'success',
        details: {
          adminTelegramId: fromUid,
          adminName: fromName,
          amount,
          previousPoints: prevPts,
          newPoints: newPts,
        },
      })
      .catch(() => {});

    const tier = getRankTierForPoints(newPts).current;
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'ranking',
        title: isGive ? 'RANKING POINTS AWARDED' : 'RANKING POINTS DEDUCTED',
        statusBadge: isGive ? `+${amount}` : `-${amount}`,
        lines: [
          `Member: <b>${escapeHtml(target.label)}</b>`,
          `Points: <code>${prevPts.toLocaleString()}</code> → <b>${newPts.toLocaleString()} pts</b>`,
          `Tier: <b>${tier.badge} ${tier.name}</b> · Updated by: <b>${escapeHtml(fromName)}</b>`,
        ],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: isGive ? 'givepoints_ok' : 'takepoints_ok',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // --- 5. /rankduel ---
  if (params.command === 'rankduel') {
    const target = await resolveTargetMember(group.id, params.message, params.args[0]);
    let uidA = fromUid;
    let nameA = fromName;
    let uidB = target.userId || '';
    let nameB = target.label;

    if (!uidB || uidB === uidA) {
      const topTwo = await db
        .select({
          uid: groupUserStats.telegramUserId,
          name: groupUserStats.firstName,
        })
        .from(groupUserStats)
        .where(eq(groupUserStats.groupId, group.id))
        .orderBy(desc(groupUserStats.rankingPoints))
        .limit(2);

      if (topTwo.length >= 2) {
        if (!target.userId) {
          uidA = topTwo[0].uid;
          nameA = topTwo[0].name;
          uidB = topTwo[1].uid;
          nameB = topTwo[1].name;
        } else {
          const alt = topTwo.find((r) => r.uid !== uidA);
          if (alt) {
            uidB = alt.uid;
            nameB = alt.name;
          }
        }
      }
    }

    if (!uidB || uidB === uidA) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: replyToId,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'ranking',
          title: 'RANK DUEL',
          statusBadge: 'USAGE',
          lines: [
            'Reply to another group member with <code>/rankduel</code> or pass <code>@username</code> to compare stats!',
          ],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'rankduel_missing_opponent',
        command: 'rankduel',
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const card = await buildRankDuelCard({
      groupId: group.id,
      uidA,
      nameA,
      uidB,
      nameB,
    });
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: card.text,
      replyMarkup: card.replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'rankduel_ok',
      command: 'rankduel',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // --- 6. /ranksetup ---
  const adminOk = await isRankingAdmin({
    chatId,
    userId: fromId,
    username: from?.username,
    senderChatId: params.message.sender_chat?.id,
  });
  if (!adminOk) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'error',
        title: 'ADMIN ONLY',
        statusBadge: 'RESTRICTED',
        lines: ['Only Group Admins can open the Ranking Control Center (/ranksetup).'],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'ranksetup_admin_only',
      command: 'ranksetup',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const card = await buildRankSetupCard(group);
  const sent = await sendTelegramMessage({
    chatId,
    replyToMessageId: replyToId,
    parseMode: 'HTML',
    text: card.text,
    replyMarkup: card.replyMarkup,
  });
  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: 'ranksetup_panel',
    command: 'ranksetup',
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

// ============================================================
// CALLBACK HANDLER (rbst:*, rtier:*, rduel:*, rset:*)
// ============================================================

export async function handleRankingProUpgradeCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = String(callback.data || '');
  const chatId = callback.message?.chat?.id ? String(callback.message.chat.id) : '';
  const messageId = callback.message?.message_id;
  const userId = callback.from?.id;

  if (!chatId || !userId || !messageId) {
    await answerTelegramCallbackQuery(callback.id, 'Action unavailable.', true);
    return { handled: false, failed: true, reason: 'rpro_cb_unavailable' };
  }

  // --- rbst:* ---
  if (data.startsWith('rbst:')) {
    const parts = data.split(':');
    const act = parts[1];
    if (act === 'set' || act === 'off') {
      const adminOk = await isRankingAdmin({
        chatId,
        userId,
        username: callback.from?.username,
      });
      if (!adminOk) {
        await answerTelegramCallbackQuery(callback.id, 'Only Group Admins can control boosts.', true);
        return { handled: true, failed: false, reason: 'rbst_cb_admin_only' };
      }
      if (act === 'off') {
        await saveRankBoostConfig(chatId, {
          multiplier: 1,
          durationMinutes: 0,
          activatedByName: callback.from?.first_name || 'Admin',
        });
        await answerTelegramCallbackQuery(callback.id, 'Boost disabled (1x)', false);
      } else {
        const mult = Number(parts[2] || 2);
        const mins = Number(parts[3] || 30);
        await saveRankBoostConfig(chatId, {
          multiplier: mult,
          durationMinutes: mins,
          activatedByName: callback.from?.first_name || 'Admin',
        });
        await answerTelegramCallbackQuery(callback.id, `${mult}x XP Boost active for ${mins}m!`, false);
      }
    } else {
      await answerTelegramCallbackQuery(callback.id, 'Boost status refreshed', false);
    }

    const card = await buildRankBoostCard(chatId);
    await editTelegramMessageText({
      chatId,
      messageId,
      text: card.text,
      parseMode: 'HTML',
      replyMarkup: card.replyMarkup,
    }).catch(() => {});
    return { handled: true, failed: false, reason: `rbst_cb_${act}` };
  }

  const group = await resolveGroupRow(
    chatId,
    callback.message?.chat?.title,
    (callback.message?.chat as { username?: string } | undefined)?.username
  );

  // --- rtier:* ---
  if (data.startsWith('rtier:')) {
    const parts = data.split(':');
    const act = parts[1];
    if (act === 'notify') {
      const adminOk = await isRankingAdmin({
        chatId,
        userId,
        username: callback.from?.username,
      });
      if (!adminOk) {
        await answerTelegramCallbackQuery(callback.id, 'Only Group Admins can toggle tier alerts.', true);
        return { handled: true, failed: false, reason: 'rtier_cb_admin_only' };
      }
      const nextOn = parts[2] === 'on';
      await saveTierNotifyConfig(chatId, nextOn);
      const targetUid = parts[3] && /^\d{3,20}$/.test(parts[3]) ? parts[3] : String(userId);
      await answerTelegramCallbackQuery(
        callback.id,
        nextOn ? 'Tier-up alerts enabled' : 'Tier-up alerts disabled',
        false
      );
      const card = await buildTierProfileCard({
        groupId: group.id,
        chatId,
        targetUserId: targetUid,
        targetName: callback.from?.first_name || `User ${targetUid}`,
        showLadder: false,
      });
      await editTelegramMessageText({
        chatId,
        messageId,
        text: card.text,
        parseMode: 'HTML',
        replyMarkup: card.replyMarkup,
      }).catch(() => {});
      return { handled: true, failed: false, reason: `rtier_cb_notify_${nextOn}` };
    }

    const targetUid = parts[2] && /^\d{3,20}$/.test(parts[2]) ? parts[2] : String(userId);
    const showLadder = act === 'ladder';
    await answerTelegramCallbackQuery(callback.id, showLadder ? 'Tier ladder' : 'Tier card refreshed', false);
    const card = await buildTierProfileCard({
      groupId: group.id,
      chatId,
      targetUserId: targetUid,
      targetName: callback.from?.first_name || `User ${targetUid}`,
      showLadder,
    });
    await editTelegramMessageText({
      chatId,
      messageId,
      text: card.text,
      parseMode: 'HTML',
      replyMarkup: card.replyMarkup,
    }).catch(() => {});
    return { handled: true, failed: false, reason: `rtier_cb_${act}` };
  }

  // --- rduel:refresh:<uidA>:<uidB> ---
  if (data.startsWith('rduel:')) {
    const parts = data.split(':');
    const uidA = parts[2] || String(userId);
    const uidB = parts[3] || String(userId);
    await answerTelegramCallbackQuery(callback.id, 'Duel stats refreshed', false);
    const card = await buildRankDuelCard({
      groupId: group.id,
      uidA,
      nameA: `User ${uidA}`,
      uidB,
      nameB: `User ${uidB}`,
    });
    await editTelegramMessageText({
      chatId,
      messageId,
      text: card.text,
      parseMode: 'HTML',
      replyMarkup: card.replyMarkup,
    }).catch(() => {});
    return { handled: true, failed: false, reason: 'rduel_cb_refresh' };
  }

  // --- rset:* ---
  if (data.startsWith('rset:')) {
    const adminOk = await isRankingAdmin({
      chatId,
      userId,
      username: callback.from?.username,
    });
    if (!adminOk) {
      await answerTelegramCallbackQuery(callback.id, 'Only Group Admins can configure Ranking.', true);
      return { handled: true, failed: false, reason: 'rset_cb_admin_only' };
    }
    const parts = data.split(':');
    const act = parts[1];
    const val = parts[2];

    if (act === 'rank') {
      const enabled = val === 'on';
      await updateGroupSettings(group.id, { rankingEnabled: enabled });
      await db
        .update(groups)
        .set({ rankingEnabled: enabled, updatedAt: new Date() })
        .where(eq(groups.id, group.id));
    } else if (act === 'spam') {
      await updateGroupSettings(group.id, { antiSpamEnabled: val === 'on' });
    } else if (act === 'tier') {
      await saveTierNotifyConfig(chatId, val === 'on');
    } else if (act === 'ppm') {
      const ppm = Math.max(1, Math.min(20, Number(val || 1)));
      await updateGroupSettings(group.id, { pointsPerMessage: ppm });
    }

    await answerTelegramCallbackQuery(callback.id, 'Ranking setting updated', false);
    const card = await buildRankSetupCard(group);
    await editTelegramMessageText({
      chatId,
      messageId,
      text: card.text,
      parseMode: 'HTML',
      replyMarkup: card.replyMarkup,
    }).catch(() => {});
    return { handled: true, failed: false, reason: `rset_cb_${act}` };
  }

  await answerTelegramCallbackQuery(callback.id, 'Updated', false);
  return { handled: true, failed: false, reason: 'rpro_cb_noop' };
}
