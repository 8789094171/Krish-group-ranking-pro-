import crypto from 'node:crypto';
import express, { type Response } from 'express';
import {
  and,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityEvents,
  aiChatMessages,
  aiChatSessions,
  aiUsageLogs,
  auditLogs,
  commandActivityLogs,
  commandFloodBlocks,
  dailyScores,
  groupBans,
  groupEventLogs,
  groupMembers,
  groups,
  groupUserStats,
  groupWarnings,
  monthlyScores,
  picWorkEdits,
  profiles,
  rankingSnapshots,
  retainedMessages,
  telegramUsers,
  tgUserProfiles,
  userPermissions,
  userPreferences,
  weeklyScores,
} from '../db/schema.ts';
import { optionalAuth, requireAdmin, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { getAiChatbotConfig } from './ai-chatbot.ts';
import {
  AI_FALLBACK_MODEL,
  AI_PRIMARY_MODEL,
  AI_PROVIDER_NAME,
  AI_SYSTEM_NAME,
  AI_SYSTEM_VERSION,
  ensureAiUsageTableReady,
  getAiProcessUptimeSeconds,
  getLastAiProbeSnapshot,
  isGeminiApiKeyConfigured,
  runLiveGeminiHealthProbe,
} from './ai-telemetry.ts';
import { escapeHtml, getPeriodKeysUtc } from './bot-leaderboard.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import { getTelegramActorContext, isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import { isMemberUnlimited } from './member-access-control.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  getTelegramChatMember,
  getTelegramUserProfilePhotoBuffer,
  hashTelegramActorId,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';

export const ADV_INFO_COMMAND_NAMES: ReadonlySet<string> = new Set([
  'aiinfo',
  'aistats',
  'aihealth',
  'memberinfo',
  'memberstats',
  'memberactivity',
  'userinfo',
  'userstats',
  'userhistory',
  'groupinfo',
  'groupgrowth',
  'groupstats',
  'groupactivity',
  'growthreport',
  'topcontributors',
]);

function toInt(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function toNum(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function maskTelegramId(id: string | null | undefined, isAdmin: boolean): string {
  if (!id) return 'Unavailable';
  if (isAdmin) return id;
  if (id.length <= 4) return '••••';
  return `•••${id.slice(-4)}`;
}

function getOpaqueRefKey(): Buffer {
  const secret =
    process.env.SESSION_SECRET ||
    process.env.TELEGRAM_BOT_TOKEN ||
    process.env.DATABASE_URL ||
    'krish-group-ranking-pro-avatar-key';
  return crypto.createHash('sha256').update(secret).digest();
}

function encodeOpaqueTelegramRef(telegramUserId: string): string {
  const key = getOpaqueRefKey();
  const iv = crypto.createHmac('sha256', key).update(telegramUserId).digest().subarray(0, 12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(telegramUserId, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `av_${iv.toString('hex')}_${tag.toString('hex')}_${encrypted.toString('hex')}`;
}

function decodeOpaqueTelegramRef(raw: string, allowRawAdminId: boolean): string | null {
  const clean = String(raw || '').trim();
  if (allowRawAdminId && /^\d{4,20}$/.test(clean)) {
    return clean;
  }
  if (!clean.startsWith('av_')) return null;
  const parts = clean.split('_');
  if (parts.length !== 4) return null;
  try {
    const key = getOpaqueRefKey();
    const iv = Buffer.from(parts[1], 'hex');
    const tag = Buffer.from(parts[2], 'hex');
    const encrypted = Buffer.from(parts[3], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    return /^\d{4,20}$/.test(decrypted) ? decrypted : null;
  } catch {
    return null;
  }
}

function buildAvatarPath(telegramUserId: string): string {
  return `/api/info/members/avatar/${encodeOpaqueTelegramRef(telegramUserId)}`;
}

function maskEmail(email: string | null | undefined, allowFull: boolean): string | null {
  if (!email) return null;
  if (allowFull) return email;
  const parts = email.split('@');
  if (parts.length !== 2) return '***';
  return `${parts[0].slice(0, 2)}***@${parts[1]}`;
}

function formatUtcTimestamp(d: Date | string | null | undefined): string {
  if (!d) return 'Unavailable';
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return 'Unavailable';
  return `${dt.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

function formatDurationSeconds(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

// ============================================================================
// 1. ADVANCED AI INFORMATION DATA BUILDER
// ============================================================================

export async function buildAiInfoSnapshot(params: {
  includeAdminDetails: boolean;
  runProbe?: boolean;
  actorUid?: string | null;
  page?: number;
  limit?: number;
  statusFilter?: string;
  modelFilter?: string;
  channelFilter?: string;
  search?: string;
}) {
  const tableReady = await ensureAiUsageTableReady();
  const configured = isGeminiApiKeyConfigured();
  const chatbotCfg = await getAiChatbotConfig(false).catch(() => null);
  const probe = params.runProbe
    ? await runLiveGeminiHealthProbe({ actorUid: params.actorUid ?? null })
    : getLastAiProbeSnapshot();

  const page = Math.max(1, params.page || 1);
  const limit = Math.min(50, Math.max(5, params.limit || 15));
  const offset = (page - 1) * limit;

  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

  let totalsRow = {
    total: 0,
    success: 0,
    failed: 0,
    timeout: 0,
    quotaExhausted: 0,
    avgLatencyMs: null as number | null,
    dailyCount: 0,
    monthlyCount: 0,
    promptTokensSum: null as number | null,
    candidatesTokensSum: null as number | null,
    totalTokensSum: null as number | null,
    recordsWithTokens: 0,
    lastSuccessAt: null as Date | null,
    lastFailureAt: null as Date | null,
  };

  let historyItems: Array<{
    id: number;
    provider: string;
    model: string;
    channel: string;
    feature: string;
    status: string;
    latencyMs: number;
    promptTokens: number | null;
    candidatesTokens: number | null;
    totalTokens: number | null;
    errorCode: string | null;
    errorMessage: string | null;
    createdAt: Date;
  }> = [];
  let historyTotal = 0;
  let recentErrors: Array<{
    id: number;
    model: string;
    channel: string;
    status: string;
    errorCode: string | null;
    errorMessage: string | null;
    createdAt: Date;
  }> = [];
  let modelBreakdown: Array<{ model: string; total: number; success: number; avgLatencyMs: number }> = [];

  if (tableReady) {
    const [agg] = await db
      .select({
        total: sql<number>`count(*)::int`,
        success: sql<number>`count(*) filter (where ${aiUsageLogs.status} = 'success')::int`,
        failed: sql<number>`count(*) filter (where ${aiUsageLogs.status} = 'failed')::int`,
        timeout: sql<number>`count(*) filter (where ${aiUsageLogs.status} = 'timeout')::int`,
        quotaExhausted: sql<number>`count(*) filter (where ${aiUsageLogs.status} = 'quota_exhausted')::int`,
        avgLatencyMs: sql<number | null>`round(avg(${aiUsageLogs.latencyMs}))::int`,
        dailyCount: sql<number>`count(*) filter (where ${aiUsageLogs.createdAt} >= ${dayStart})::int`,
        monthlyCount: sql<number>`count(*) filter (where ${aiUsageLogs.createdAt} >= ${monthStart})::int`,
        promptTokensSum: sql<number | null>`sum(${aiUsageLogs.promptTokens})::int`,
        candidatesTokensSum: sql<number | null>`sum(${aiUsageLogs.candidatesTokens})::int`,
        totalTokensSum: sql<number | null>`sum(${aiUsageLogs.totalTokens})::int`,
        recordsWithTokens: sql<number>`count(${aiUsageLogs.totalTokens})::int`,
        lastSuccessAt: sql<Date | null>`max(${aiUsageLogs.createdAt}) filter (where ${aiUsageLogs.status} = 'success')`,
        lastFailureAt: sql<Date | null>`max(${aiUsageLogs.createdAt}) filter (where ${aiUsageLogs.status} <> 'success')`,
      })
      .from(aiUsageLogs);

    if (agg) {
      const coerceDate = (raw: unknown): Date | null => {
        if (!raw) return null;
        if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
        const parsed = new Date(String(raw));
        return Number.isNaN(parsed.getTime()) ? null : parsed;
      };
      totalsRow = {
        total: toInt(agg.total),
        success: toInt(agg.success),
        failed: toInt(agg.failed),
        timeout: toInt(agg.timeout),
        quotaExhausted: toInt(agg.quotaExhausted),
        avgLatencyMs: agg.avgLatencyMs !== null ? Number(agg.avgLatencyMs) : null,
        dailyCount: toInt(agg.dailyCount),
        monthlyCount: toInt(agg.monthlyCount),
        promptTokensSum: agg.promptTokensSum !== null ? Number(agg.promptTokensSum) : null,
        candidatesTokensSum: agg.candidatesTokensSum !== null ? Number(agg.candidatesTokensSum) : null,
        totalTokensSum: agg.totalTokensSum !== null ? Number(agg.totalTokensSum) : null,
        recordsWithTokens: toInt(agg.recordsWithTokens),
        lastSuccessAt: coerceDate(agg.lastSuccessAt),
        lastFailureAt: coerceDate(agg.lastFailureAt),
      };
    }

    const filters = [];
    if (params.statusFilter && params.statusFilter !== 'all') {
      filters.push(eq(aiUsageLogs.status, params.statusFilter));
    }
    if (params.modelFilter && params.modelFilter !== 'all') {
      filters.push(eq(aiUsageLogs.model, params.modelFilter));
    }
    if (params.channelFilter && params.channelFilter !== 'all') {
      filters.push(eq(aiUsageLogs.channel, params.channelFilter));
    }
    if (params.search && params.search.trim()) {
      const q = `%${params.search.trim()}%`;
      filters.push(
        or(
          ilike(aiUsageLogs.model, q),
          ilike(aiUsageLogs.feature, q),
          ilike(aiUsageLogs.channel, q),
          ilike(aiUsageLogs.errorCode, q)
        )!
      );
    }

    const whereClause = filters.length > 0 ? and(...filters) : undefined;
    const [[countRow], rows, errRows, modelRows] = await Promise.all([
      db.select({ cnt: sql<number>`count(*)::int` }).from(aiUsageLogs).where(whereClause),
      db
        .select({
          id: aiUsageLogs.id,
          provider: aiUsageLogs.provider,
          model: aiUsageLogs.model,
          channel: aiUsageLogs.channel,
          feature: aiUsageLogs.feature,
          status: aiUsageLogs.status,
          latencyMs: aiUsageLogs.latencyMs,
          promptTokens: aiUsageLogs.promptTokens,
          candidatesTokens: aiUsageLogs.candidatesTokens,
          totalTokens: aiUsageLogs.totalTokens,
          errorCode: aiUsageLogs.errorCode,
          errorMessage: aiUsageLogs.errorMessage,
          createdAt: aiUsageLogs.createdAt,
        })
        .from(aiUsageLogs)
        .where(whereClause)
        .orderBy(desc(aiUsageLogs.createdAt), desc(aiUsageLogs.id))
        .limit(limit)
        .offset(offset),
      params.includeAdminDetails
        ? db
            .select({
              id: aiUsageLogs.id,
              model: aiUsageLogs.model,
              channel: aiUsageLogs.channel,
              status: aiUsageLogs.status,
              errorCode: aiUsageLogs.errorCode,
              errorMessage: aiUsageLogs.errorMessage,
              createdAt: aiUsageLogs.createdAt,
            })
            .from(aiUsageLogs)
            .where(sql`${aiUsageLogs.status} <> 'success'`)
            .orderBy(desc(aiUsageLogs.createdAt))
            .limit(8)
        : Promise.resolve([]),
      db
        .select({
          model: aiUsageLogs.model,
          total: sql<number>`count(*)::int`,
          success: sql<number>`count(*) filter (where ${aiUsageLogs.status} = 'success')::int`,
          avgLatencyMs: sql<number>`coalesce(round(avg(${aiUsageLogs.latencyMs})), 0)::int`,
        })
        .from(aiUsageLogs)
        .groupBy(aiUsageLogs.model)
        .orderBy(desc(sql`count(*)`)),
    ]);

    historyTotal = toInt(countRow?.cnt);
    historyItems = rows.map((r) => ({
      ...r,
      errorMessage: params.includeAdminDetails ? r.errorMessage : r.errorCode ? `Error: ${r.errorCode}` : null,
    }));
    recentErrors = errRows;
    modelBreakdown = modelRows;
  }

  const [[sessionStats], [picAiStats]] = await Promise.all([
    db
      .select({
        sessions: sql<number>`count(distinct ${aiChatSessions.id})::int`,
        messages: sql<number>`count(${aiChatMessages.id})::int`,
      })
      .from(aiChatSessions)
      .leftJoin(aiChatMessages, eq(aiChatMessages.sessionId, aiChatSessions.id)),
    db
      .select({
        aiAssistedEdits: sql<number>`count(*) filter (where ${picWorkEdits.aiAssisted} = true)::int`,
      })
      .from(picWorkEdits),
  ]);

  let connectionStatus: 'connected' | 'unconfigured' | 'quota_exhausted' | 'api_key_invalid' | 'error' | 'unverified' =
    'unverified';
  let connectionNote = 'API key is present. Run a live probe or make an AI request to verify response connectivity.';

  if (!configured) {
    connectionStatus = 'unconfigured';
    connectionNote = 'GEMINI_API_KEY is not configured in server secrets.';
  } else if (probe) {
    connectionStatus = probe.status;
    connectionNote = probe.message;
  } else if (totalsRow.lastSuccessAt && (!totalsRow.lastFailureAt || totalsRow.lastSuccessAt >= totalsRow.lastFailureAt)) {
    connectionStatus = 'connected';
    connectionNote = `Last verified successful response at ${formatUtcTimestamp(totalsRow.lastSuccessAt)}.`;
  } else if (totalsRow.lastFailureAt) {
    connectionStatus = totalsRow.quotaExhausted > 0 ? 'quota_exhausted' : 'error';
    connectionNote = `Most recent AI request failed at ${formatUtcTimestamp(totalsRow.lastFailureAt)}.`;
  }

  const totalFailedAll = totalsRow.failed + totalsRow.timeout + totalsRow.quotaExhausted;
  const responseStatus =
    !configured
      ? 'Disabled (No API Key)'
      : totalsRow.total === 0 && !probe
        ? 'Idle (No Requests Logged Yet)'
        : connectionStatus === 'connected'
          ? 'Operational'
          : connectionStatus === 'quota_exhausted'
            ? 'Quota Limited (429)'
            : 'Degraded';

  return {
    ok: true,
    system: {
      name: AI_SYSTEM_NAME,
      version: AI_SYSTEM_VERSION,
      provider: AI_PROVIDER_NAME,
      primaryModel: AI_PRIMARY_MODEL,
      fallbackModel: AI_FALLBACK_MODEL,
      configured,
      uptimeSeconds: getAiProcessUptimeSeconds(),
      uptimeFormatted: formatDurationSeconds(getAiProcessUptimeSeconds()),
      uptimeNote: 'Measured continuously since active backend process start.',
      personaName: chatbotCfg?.botPersonaName ?? 'Krish AI',
    },
    connection: {
      status: connectionStatus,
      responseStatus,
      note: connectionNote,
      lastCheckedAt: probe?.checkedAt ?? null,
      lastProbeLatencyMs: probe?.latencyMs ?? null,
      lastProbeModel: probe?.model ?? null,
    },
    metrics: {
      totalRequests: totalsRow.total,
      successfulRequests: totalsRow.success,
      failedRequests: totalFailedAll,
      errorBreakdown: {
        failed: totalsRow.failed,
        timeout: totalsRow.timeout,
        quotaExhausted: totalsRow.quotaExhausted,
      },
      successRatePct:
        totalsRow.total > 0 ? Number(((totalsRow.success / totalsRow.total) * 100).toFixed(1)) : null,
      avgResponseTimeMs: totalsRow.avgLatencyMs,
      dailyUsage: totalsRow.dailyCount,
      monthlyUsage: totalsRow.monthlyCount,
      lastSuccessfulRequestAt: totalsRow.lastSuccessAt ? totalsRow.lastSuccessAt.toISOString() : null,
      webSessionsCount: toInt(sessionStats?.sessions),
      webMessagesCount: toInt(sessionStats?.messages),
      picWorkAiAssists: toInt(picAiStats?.aiAssistedEdits),
      tokenUsage: {
        available: totalsRow.recordsWithTokens > 0,
        promptTokens: totalsRow.promptTokensSum,
        candidatesTokens: totalsRow.candidatesTokensSum,
        totalTokens: totalsRow.totalTokensSum,
        recordsWithTokens: totalsRow.recordsWithTokens,
        note:
          totalsRow.recordsWithTokens > 0
            ? `Measured directly from Gemini usageMetadata across ${totalsRow.recordsWithTokens} logged call(s).`
            : 'Token usage unavailable — no calls with usageMetadata recorded in telemetry log yet.',
      },
      modelBreakdown,
    },
    featureAvailability: [
      {
        key: 'telegram_ai_chat',
        label: 'Telegram AI Chat (/ai, Krish)',
        available: configured && Boolean(chatbotCfg?.enabled ?? true),
        detail: !configured
          ? 'Unavailable: GEMINI_API_KEY missing'
          : chatbotCfg?.enabled === false
            ? 'Paused in AI Chatbot Config'
            : `Enabled (Private: ${chatbotCfg?.replyInPrivate ? 'On' : 'Off'}, Groups: ${chatbotCfg?.replyInGroupsOnMentionOrReply ? 'On' : 'Off'})`,
      },
      {
        key: 'web_ai_assistant',
        label: 'Web AI Assistant Sessions',
        available: configured,
        detail: configured ? `Ready (${toInt(sessionStats?.sessions)} saved sessions)` : 'Unavailable: GEMINI_API_KEY missing',
      },
      {
        key: 'ai_bot_studio',
        label: 'AI Bot Studio Code & Prompt Engine',
        available: configured,
        detail: configured ? `Model: ${AI_PRIMARY_MODEL}` : 'Unavailable: GEMINI_API_KEY missing',
      },
      {
        key: 'pic_work_ai',
        label: 'PIC WORK & Photo Studio AI Describe',
        available: configured,
        detail: configured ? `${toInt(picAiStats?.aiAssistedEdits)} AI-assisted edits logged` : 'Unavailable: GEMINI_API_KEY missing',
      },
      {
        key: 'arena_ai_recap',
        label: 'Arena AI Season Recap',
        available: configured,
        detail: configured ? 'Ready for seasonal summary generation' : 'Unavailable: GEMINI_API_KEY missing',
      },
    ],
    diagnostics: {
      telemetryTableReady: tableReady,
      errorCount: totalFailedAll,
      recentErrors: params.includeAdminDetails ? recentErrors : [],
      restrictedNotice: params.includeAdminDetails
        ? null
        : 'Detailed raw error stack/payload diagnostics are restricted to platform administrators.',
    },
    history: {
      items: historyItems,
      total: historyTotal,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(historyTotal / limit)),
    },
  };
}

// ============================================================================
// 2. ADVANCED MEMBER INFORMATION QUERIES
// ============================================================================

export async function queryAdvancedMembers(params: {
  isAdmin: boolean;
  groupId?: number | null;
  search?: string;
  activityFilter?: string; // 'all' | 'today' | 'week' | 'month' | 'admins'
  sortBy?: string; // 'rank' | 'messages' | 'lastSeen' | 'points'
  page?: number;
  limit?: number;
}) {
  const page = Math.max(1, params.page || 1);
  const limit = Math.min(50, Math.max(5, params.limit || 20));
  const offset = (page - 1) * limit;

  const now = new Date();
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  const conditions = [eq(groups.isActive, true)];
  if (params.groupId && Number.isInteger(params.groupId) && params.groupId > 0) {
    conditions.push(eq(groupMembers.groupId, params.groupId));
  }
  if (params.search && params.search.trim()) {
    const q = `%${params.search.trim().replace(/^@/, '')}%`;
    conditions.push(
      or(
        ilike(groupMembers.firstName, q),
        ilike(groupMembers.lastName, q),
        ilike(groupMembers.username, q),
        params.isAdmin ? ilike(groupMembers.telegramUserId, q) : sql`false`
      )!
    );
  }
  if (params.activityFilter === 'today') {
    conditions.push(gte(groupMembers.lastSeenAt, dayAgo));
  } else if (params.activityFilter === 'week') {
    conditions.push(gte(groupMembers.lastSeenAt, weekAgo));
  } else if (params.activityFilter === 'month') {
    conditions.push(gte(groupMembers.lastSeenAt, monthAgo));
  } else if (params.activityFilter === 'admins') {
    conditions.push(eq(groupMembers.isAdmin, true));
  }

  const whereClause = and(...conditions);

  const orderClause =
    params.sortBy === 'messages'
      ? [desc(groupMembers.messageCount), desc(groupMembers.lastSeenAt)]
      : params.sortBy === 'lastSeen'
        ? [desc(groupMembers.lastSeenAt), desc(groupMembers.messageCount)]
        : [
            desc(sql`coalesce(${groupUserStats.rankingPoints}, 0) + coalesce(${groupUserStats.gamePoints}, 0)`),
            desc(groupMembers.messageCount),
          ];

  const [[countRow], rawRows, groupOptions] = await Promise.all([
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(whereClause),
    db
      .select({
        id: groupMembers.id,
        groupId: groupMembers.groupId,
        groupTitle: groups.title,
        groupUsername: groups.username,
        telegramChatId: groupMembers.telegramChatId,
        telegramUserId: groupMembers.telegramUserId,
        firstName: groupMembers.firstName,
        lastName: groupMembers.lastName,
        username: groupMembers.username,
        isBot: groupMembers.isBot,
        isAdmin: groupMembers.isAdmin,
        status: groupMembers.status,
        messageCount: groupMembers.messageCount,
        lastSeenAt: groupMembers.lastSeenAt,
        createdAt: groupMembers.createdAt,
        rankingPoints: sql<number>`coalesce(${groupUserStats.rankingPoints}, 0)::int`,
        gamePoints: sql<number>`coalesce(${groupUserStats.gamePoints}, 0)::int`,
        gamesPlayed: sql<number>`coalesce(${groupUserStats.gamesPlayed}, 0)::int`,
        gamesWon: sql<number>`coalesce(${groupUserStats.gamesWon}, 0)::int`,
        statMessagesCount: sql<number>`coalesce(${groupUserStats.messagesCount}, 0)::int`,
      })
      .from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .leftJoin(
        groupUserStats,
        and(
          eq(groupUserStats.groupId, groupMembers.groupId),
          eq(groupUserStats.telegramUserId, groupMembers.telegramUserId)
        )
      )
      .where(whereClause)
      .orderBy(...orderClause)
      .limit(limit)
      .offset(offset),
    db
      .select({
        id: groups.id,
        title: groups.title,
        username: groups.username,
        memberCount: groups.memberCount,
      })
      .from(groups)
      .where(eq(groups.isActive, true))
      .orderBy(desc(groups.allTimeScore))
      .limit(100),
  ]);

  // Correlate real daily/weekly/monthly activity counts via HMAC-SHA256 actorHash for visible page
  const periods = getPeriodKeysUtc(now);
  const actorHashes = rawRows.map((r) => ({
    rowKey: `${r.groupId}:${r.telegramUserId}`,
    groupId: r.groupId,
    actorHash: hashTelegramActorId(r.telegramUserId),
  }));
  const uniqueHashes = [...new Set(actorHashes.map((a) => a.actorHash))];
  const uniqueGroupIds = [...new Set(actorHashes.map((a) => a.groupId))];

  const activityByActorGroup = new Map<
    string,
    { daily: number; weekly: number; monthly: number; pointsTotal: number }
  >();
  if (uniqueHashes.length > 0 && uniqueGroupIds.length > 0) {
    const actRows = await db
      .select({
        groupId: activityEvents.groupId,
        actorHash: activityEvents.actorHash,
        daily: sql<number>`count(*) filter (where ${activityEvents.eventDate} = ${periods.scoreDate} and ${activityEvents.isAccepted} = true)::int`,
        weekly: sql<number>`count(*) filter (where ${activityEvents.eventWeek} = ${periods.scoreWeek} and ${activityEvents.isAccepted} = true)::int`,
        monthly: sql<number>`count(*) filter (where ${activityEvents.eventMonth} = ${periods.scoreMonth} and ${activityEvents.isAccepted} = true)::int`,
        pointsTotal: sql<string>`coalesce(sum(case when ${activityEvents.isAccepted} = true then ${activityEvents.pointsAwarded} else 0 end), 0)::text`,
      })
      .from(activityEvents)
      .where(
        and(
          inArray(activityEvents.groupId, uniqueGroupIds),
          inArray(activityEvents.actorHash, uniqueHashes)
        )
      )
      .groupBy(activityEvents.groupId, activityEvents.actorHash);

    for (const ar of actRows) {
      activityByActorGroup.set(`${ar.groupId}:${ar.actorHash}`, {
        daily: toInt(ar.daily),
        weekly: toInt(ar.weekly),
        monthly: toInt(ar.monthly),
        pointsTotal: toNum(ar.pointsTotal),
      });
    }
  }

  const total = toInt(countRow?.cnt);
  const items = rawRows.map((row, idx) => {
    const totalPoints = row.rankingPoints + row.gamePoints;
    const hash = hashTelegramActorId(row.telegramUserId);
    const act = activityByActorGroup.get(`${row.groupId}:${hash}`);
    const effMsgs = Math.max(row.messageCount, row.statMessagesCount);
    return {
      rankPosition: offset + idx + 1,
      groupId: row.groupId,
      groupTitle: row.groupTitle,
      groupUsername: row.groupUsername,
      telegramChatId: params.isAdmin ? row.telegramChatId : null,
      telegramUserId: params.isAdmin ? row.telegramUserId : null,
      maskedTelegramUserId: maskTelegramId(row.telegramUserId, params.isAdmin),
      memberRef: encodeOpaqueTelegramRef(row.telegramUserId),
      firstName: row.firstName || 'Member',
      lastName: row.lastName || null,
      username: row.username || null,
      isBot: row.isBot,
      isAdmin: row.isAdmin,
      membershipStatus: row.status,
      messageCount: effMsgs,
      rankingPoints: row.rankingPoints,
      gamePoints: row.gamePoints,
      totalPoints,
      verifiedEventPoints: act?.pointsTotal ?? 0,
      dailyActivity: act?.daily ?? 0,
      weeklyActivity: act?.weekly ?? 0,
      monthlyActivity: act?.monthly ?? 0,
      gamesPlayed: row.gamesPlayed,
      gamesWon: row.gamesWon,
      joinedOrFirstObservedAt: row.createdAt,
      lastSeenAt: row.lastSeenAt,
      avatarPath: buildAvatarPath(row.telegramUserId),
    };
  });

  return {
    ok: true,
    items,
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    groups: groupOptions,
    discoveryNotice:
      'Showing observed members captured from real Telegram messages, commands, and join/leave events. Telegram Bot API does not allow listing silent non-interacting members.',
  };
}

export async function getAdvancedMemberDetail(params: {
  groupId: number;
  telegramUserId: string;
  isAdmin: boolean;
}) {
  const [row] = await db
    .select({
      member: groupMembers,
      groupTitle: groups.title,
      groupUsername: groups.username,
      groupChatId: groups.telegramChatId,
      stats: groupUserStats,
    })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .leftJoin(
      groupUserStats,
      and(
        eq(groupUserStats.groupId, groupMembers.groupId),
        eq(groupUserStats.telegramUserId, groupMembers.telegramUserId)
      )
    )
    .where(
      and(
        eq(groupMembers.groupId, params.groupId),
        eq(groupMembers.telegramUserId, params.telegramUserId)
      )
    )
    .limit(1);

  if (!row) return null;

  const actorHash = hashTelegramActorId(params.telegramUserId);
  const now = new Date();
  const periods = getPeriodKeysUtc(now);

  const [[actAgg], recentEvents, rankBetterRow, liveMember, warnCountRow, recentCmds] = await Promise.all([
    db
      .select({
        daily: sql<number>`count(*) filter (where ${activityEvents.eventDate} = ${periods.scoreDate} and ${activityEvents.isAccepted} = true)::int`,
        weekly: sql<number>`count(*) filter (where ${activityEvents.eventWeek} = ${periods.scoreWeek} and ${activityEvents.isAccepted} = true)::int`,
        monthly: sql<number>`count(*) filter (where ${activityEvents.eventMonth} = ${periods.scoreMonth} and ${activityEvents.isAccepted} = true)::int`,
        acceptedTotal: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = true)::int`,
        rejectedTotal: sql<number>`count(*) filter (where ${activityEvents.isAccepted} = false)::int`,
        pointsTotal: sql<string>`coalesce(sum(case when ${activityEvents.isAccepted} = true then ${activityEvents.pointsAwarded} else 0 end), 0)::text`,
      })
      .from(activityEvents)
      .where(and(eq(activityEvents.groupId, params.groupId), eq(activityEvents.actorHash, actorHash))),
    db
      .select({
        id: activityEvents.id,
        eventType: activityEvents.eventType,
        pointsAwarded: activityEvents.pointsAwarded,
        isAccepted: activityEvents.isAccepted,
        rejectionReason: activityEvents.rejectionReason,
        eventTimestamp: activityEvents.eventTimestamp,
      })
      .from(activityEvents)
      .where(and(eq(activityEvents.groupId, params.groupId), eq(activityEvents.actorHash, actorHash)))
      .orderBy(desc(activityEvents.eventTimestamp))
      .limit(20),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(groupUserStats)
      .where(
        and(
          eq(groupUserStats.groupId, params.groupId),
          sql`(${groupUserStats.rankingPoints} + ${groupUserStats.gamePoints}) > ${
            (row.stats?.rankingPoints ?? 0) + (row.stats?.gamePoints ?? 0)
          }`
        )
      ),
    getTelegramChatMember(row.groupChatId, params.telegramUserId).catch(() => null),
    db
      .select({ activeWarns: sql<number>`count(*) filter (where ${groupWarnings.isActive} = true)::int` })
      .from(groupWarnings)
      .where(
        and(
          eq(groupWarnings.groupId, params.groupId),
          eq(groupWarnings.targetTelegramUserId, params.telegramUserId)
        )
      ),
    db
      .select({
        command: commandActivityLogs.command,
        category: commandActivityLogs.category,
        createdAt: commandActivityLogs.createdAt,
      })
      .from(commandActivityLogs)
      .where(
        and(
          eq(commandActivityLogs.telegramChatId, row.groupChatId),
          eq(commandActivityLogs.telegramUserId, params.telegramUserId)
        )
      )
      .orderBy(desc(commandActivityLogs.createdAt))
      .limit(12),
  ]);

  const liveStatus = liveMember && liveMember.ok && liveMember.member ? liveMember.member.status : row.member.status;
  const liveIsAdmin = liveStatus === 'creator' || liveStatus === 'administrator' || row.member.isAdmin;

  return {
    ok: true,
    member: {
      groupId: row.member.groupId,
      groupTitle: row.groupTitle,
      groupUsername: row.groupUsername,
      telegramUserId: params.isAdmin ? row.member.telegramUserId : null,
      maskedTelegramUserId: maskTelegramId(row.member.telegramUserId, params.isAdmin),
      firstName: row.member.firstName,
      lastName: row.member.lastName,
      username: row.member.username,
      membershipStatus: liveStatus,
      isAdmin: liveIsAdmin,
      isBot: row.member.isBot,
      joinedOrFirstObservedAt: row.member.createdAt,
      joiningDateNote: 'First join or interaction recorded by bot (Telegram does not expose prior pre-bot join timestamps).',
      lastSeenAt: row.member.lastSeenAt,
      rankPosition: toInt(rankBetterRow[0]?.cnt) + 1,
      messageCount: Math.max(row.member.messageCount, row.stats?.messagesCount ?? 0),
      rankingPoints: row.stats?.rankingPoints ?? 0,
      gamePoints: row.stats?.gamePoints ?? 0,
      totalPoints: (row.stats?.rankingPoints ?? 0) + (row.stats?.gamePoints ?? 0),
      verifiedEventPoints: toNum(actAgg?.pointsTotal),
      dailyActivity: toInt(actAgg?.daily),
      weeklyActivity: toInt(actAgg?.weekly),
      monthlyActivity: toInt(actAgg?.monthly),
      acceptedEvents: toInt(actAgg?.acceptedTotal),
      filteredEvents: toInt(actAgg?.rejectedTotal),
      gamesPlayed: row.stats?.gamesPlayed ?? 0,
      gamesWon: row.stats?.gamesWon ?? 0,
      activeWarnings: toInt(warnCountRow[0]?.activeWarns),
      avatarPath: buildAvatarPath(row.member.telegramUserId),
      contributionHistory: recentEvents.map((e) => ({
        id: e.id,
        eventType: e.eventType,
        pointsAwarded: toNum(e.pointsAwarded),
        isAccepted: e.isAccepted,
        rejectionReason: e.rejectionReason,
        timestamp: e.eventTimestamp,
      })),
      recentCommands: recentCmds,
    },
  };
}

// ============================================================================
// 3. ADVANCED USER INFORMATION QUERIES (WITH PRIVACY PROTECTION)
// ============================================================================

export async function queryAdvancedUsers(params: {
  search?: string;
  filter?: string; // 'all' | 'vip' | 'dm_enabled' | 'blocked' | 'registered' | 'admins'
  page?: number;
  limit?: number;
}) {
  const page = Math.max(1, params.page || 1);
  const limit = Math.min(50, Math.max(5, params.limit || 20));
  const offset = (page - 1) * limit;

  const conds = [];
  if (params.search && params.search.trim()) {
    const q = `%${params.search.trim().replace(/^@/, '')}%`;
    conds.push(
      or(
        ilike(telegramUsers.firstName, q),
        ilike(telegramUsers.lastName, q),
        ilike(telegramUsers.username, q),
        ilike(telegramUsers.telegramUserId, q),
        ilike(profiles.email, q)
      )!
    );
  }
  if (params.filter === 'dm_enabled') {
    conds.push(eq(telegramUsers.canReceiveDm, true));
  } else if (params.filter === 'blocked') {
    conds.push(eq(telegramUsers.isBlocked, true));
  } else if (params.filter === 'vip') {
    conds.push(eq(tgUserProfiles.isVip, true));
  } else if (params.filter === 'registered') {
    conds.push(sql`${profiles.uid} IS NOT NULL`);
  } else if (params.filter === 'admins') {
    conds.push(eq(profiles.role, 'admin'));
  }

  const whereClause = conds.length > 0 ? and(...conds) : undefined;

  const [[countRow], rows] = await Promise.all([
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(telegramUsers)
      .leftJoin(tgUserProfiles, eq(tgUserProfiles.telegramUserId, telegramUsers.telegramUserId))
      .leftJoin(profiles, eq(profiles.telegramUserId, telegramUsers.telegramUserId))
      .where(whereClause),
    db
      .select({
        telegramUserId: telegramUsers.telegramUserId,
        firstName: telegramUsers.firstName,
        lastName: telegramUsers.lastName,
        username: telegramUsers.username,
        canReceiveDm: telegramUsers.canReceiveDm,
        isBlocked: telegramUsers.isBlocked,
        blockReason: telegramUsers.blockReason,
        lastInteractionAt: telegramUsers.lastInteractionAt,
        registeredAt: telegramUsers.createdAt,
        vipTier: tgUserProfiles.vipTier,
        isVip: tgUserProfiles.isVip,
        vipExpiresAt: tgUserProfiles.vipExpiresAt,
        xp: tgUserProfiles.xp,
        level: tgUserProfiles.level,
        coins: tgUserProfiles.coins,
        streakDays: tgUserProfiles.streakDays,
        profileUid: profiles.uid,
        profileEmail: profiles.email,
        profileRole: profiles.role,
        profileCreatedAt: profiles.createdAt,
      })
      .from(telegramUsers)
      .leftJoin(tgUserProfiles, eq(tgUserProfiles.telegramUserId, telegramUsers.telegramUserId))
      .leftJoin(profiles, eq(profiles.telegramUserId, telegramUsers.telegramUserId))
      .where(whereClause)
      .orderBy(desc(telegramUsers.lastInteractionAt))
      .limit(limit)
      .offset(offset),
  ]);

  const tgIds = rows.map((r) => r.telegramUserId);
  const groupCounts = new Map<string, { groups: number; messages: number; rankingPoints: number }>();
  const cmdCounts = new Map<string, number>();

  if (tgIds.length > 0) {
    const [mRows, cRows] = await Promise.all([
      db
        .select({
          telegramUserId: groupMembers.telegramUserId,
          groupCount: sql<number>`count(distinct ${groupMembers.groupId})::int`,
          messages: sql<number>`coalesce(sum(${groupMembers.messageCount}), 0)::int`,
        })
        .from(groupMembers)
        .where(inArray(groupMembers.telegramUserId, tgIds))
        .groupBy(groupMembers.telegramUserId),
      db
        .select({
          telegramUserId: commandActivityLogs.telegramUserId,
          cnt: sql<number>`count(*)::int`,
        })
        .from(commandActivityLogs)
        .where(inArray(commandActivityLogs.telegramUserId, tgIds))
        .groupBy(commandActivityLogs.telegramUserId),
    ]);

    for (const mr of mRows) {
      groupCounts.set(mr.telegramUserId, {
        groups: toInt(mr.groupCount),
        messages: toInt(mr.messages),
        rankingPoints: 0,
      });
    }
    for (const cr of cRows) {
      cmdCounts.set(cr.telegramUserId, toInt(cr.cnt));
    }
  }

  const total = toInt(countRow?.cnt);
  const items = rows.map((r) => {
    const gc = groupCounts.get(r.telegramUserId);
    const vipActive = Boolean(r.isVip && (!r.vipExpiresAt || r.vipExpiresAt.getTime() > Date.now()));
    return {
      telegramUserId: r.telegramUserId,
      firstName: r.firstName || 'User',
      lastName: r.lastName || null,
      username: r.username || null,
      registeredAt: r.profileCreatedAt ?? r.registeredAt,
      lastInteractionAt: r.lastInteractionAt,
      canReceiveDm: r.canReceiveDm,
      isBlocked: r.isBlocked,
      blockReason: r.blockReason,
      role: r.profileRole || 'member',
      webLinked: Boolean(r.profileUid),
      email: r.profileEmail || null,
      observedGroupsCount: gc?.groups ?? 0,
      totalMessages: gc?.messages ?? 0,
      commandsUsedCount: cmdCounts.get(r.telegramUserId) ?? 0,
      level: r.level ?? 1,
      xp: r.xp ?? 0,
      coins: r.coins ?? 0,
      streakDays: r.streakDays ?? 0,
      subscription: {
        isVip: vipActive,
        tier: vipActive ? r.vipTier || 'VIP' : 'Standard',
        expiresAt: r.vipExpiresAt ? r.vipExpiresAt.toISOString() : null,
      },
      avatarPath: buildAvatarPath(r.telegramUserId),
    };
  });

  return {
    ok: true,
    items,
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

export async function getAdvancedUserDetail(params: {
  telegramUserId: string;
  includePrivateDetails: boolean;
}) {
  const uid = params.telegramUserId;
  const [
    [tgUser],
    [walletProfile],
    [webProfile],
    [prefs],
    observedGroups,
    groupStatsRows,
    cmdBreakdown,
    recentCommands,
    warnCountRow,
    banCountRow,
    floodBlockRow,
    unlimitedActive,
  ] = await Promise.all([
    db.select().from(telegramUsers).where(eq(telegramUsers.telegramUserId, uid)).limit(1),
    db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, uid)).limit(1),
    db.select().from(profiles).where(eq(profiles.telegramUserId, uid)).limit(1),
    db.select().from(userPreferences).where(eq(userPreferences.telegramUserId, uid)).limit(1),
    db
      .select({
        groupId: groupMembers.groupId,
        groupTitle: groups.title,
        groupUsername: groups.username,
        status: groupMembers.status,
        isAdmin: groupMembers.isAdmin,
        messageCount: groupMembers.messageCount,
        lastSeenAt: groupMembers.lastSeenAt,
        firstObservedAt: groupMembers.createdAt,
      })
      .from(groupMembers)
      .innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(eq(groupMembers.telegramUserId, uid))
      .orderBy(desc(groupMembers.messageCount)),
    db
      .select({
        groupId: groupUserStats.groupId,
        rankingPoints: groupUserStats.rankingPoints,
        gamePoints: groupUserStats.gamePoints,
        gamesPlayed: groupUserStats.gamesPlayed,
        gamesWon: groupUserStats.gamesWon,
        messagesCount: groupUserStats.messagesCount,
      })
      .from(groupUserStats)
      .where(eq(groupUserStats.telegramUserId, uid)),
    db
      .select({
        command: commandActivityLogs.command,
        category: commandActivityLogs.category,
        count: sql<number>`count(*)::int`,
        lastUsedAt: sql<Date>`max(${commandActivityLogs.createdAt})`,
      })
      .from(commandActivityLogs)
      .where(eq(commandActivityLogs.telegramUserId, uid))
      .groupBy(commandActivityLogs.command, commandActivityLogs.category)
      .orderBy(desc(sql`count(*)`))
      .limit(15),
    db
      .select({
        id: commandActivityLogs.id,
        command: commandActivityLogs.command,
        category: commandActivityLogs.category,
        status: commandActivityLogs.status,
        telegramChatId: commandActivityLogs.telegramChatId,
        createdAt: commandActivityLogs.createdAt,
      })
      .from(commandActivityLogs)
      .where(eq(commandActivityLogs.telegramUserId, uid))
      .orderBy(desc(commandActivityLogs.createdAt))
      .limit(20),
    db
      .select({ cnt: sql<number>`count(*) filter (where ${groupWarnings.isActive} = true)::int` })
      .from(groupWarnings)
      .where(eq(groupWarnings.targetTelegramUserId, uid)),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(groupBans)
      .where(eq(groupBans.telegramUserId, uid)),
    db
      .select({ cnt: sql<number>`count(*) filter (where ${commandFloodBlocks.status} = 'BLOCKED')::int` })
      .from(commandFloodBlocks)
      .where(eq(commandFloodBlocks.telegramUserId, uid)),
    isMemberUnlimited({ userId: uid }).catch(() => false),
  ]);

  if (!tgUser && !walletProfile && observedGroups.length === 0) {
    return null;
  }

  let accountPermissions = null;
  if (webProfile?.uid && params.includePrivateDetails) {
    const [permRow] = await db
      .select()
      .from(userPermissions)
      .where(eq(userPermissions.userUid, webProfile.uid))
      .limit(1);
    accountPermissions = permRow || null;
  }

  const statByGroupId = new Map(groupStatsRows.map((s) => [s.groupId, s]));
  const totalRankingPoints = groupStatsRows.reduce((s, r) => s + r.rankingPoints + r.gamePoints, 0);
  const totalMessages = observedGroups.reduce((s, g) => s + g.messageCount, 0);
  const totalCommands = cmdBreakdown.reduce((s, c) => s + toInt(c.count), 0);

  // Global wallet rank among tracked profiles
  const [betterWalletRow] = walletProfile
    ? await db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(tgUserProfiles)
        .where(sql`${tgUserProfiles.xp} > ${walletProfile.xp}`)
    : [{ cnt: 0 }];

  const vipActive = Boolean(
    walletProfile?.isVip &&
      (!walletProfile.vipExpiresAt || walletProfile.vipExpiresAt.getTime() > Date.now())
  );

  return {
    ok: true,
    user: {
      telegramUserId: params.includePrivateDetails ? uid : maskTelegramId(uid, false),
      rawTelegramUserId: params.includePrivateDetails ? uid : null,
      firstName: tgUser?.firstName || walletProfile?.firstName || observedGroups[0]?.groupTitle || 'Telegram User',
      lastName: tgUser?.lastName || walletProfile?.lastName || null,
      username: tgUser?.username || walletProfile?.username || null,
      systemRegisteredAt: (webProfile?.createdAt ?? tgUser?.createdAt ?? walletProfile?.createdAt)?.toISOString() ?? null,
      lastInteractionAt: tgUser?.lastInteractionAt?.toISOString() ?? null,
      avatarPath: buildAvatarPath(uid),
      webLinked: Boolean(webProfile),
      role: webProfile?.role || 'member',
      email: params.includePrivateDetails ? maskEmail(webProfile?.email, true) : null,
      userRanking: {
        globalXpRank: walletProfile ? toInt(betterWalletRow?.cnt) + 1 : null,
        level: walletProfile?.level ?? 1,
        xp: walletProfile?.xp ?? 0,
        coins: walletProfile?.coins ?? 0,
        streakDays: walletProfile?.streakDays ?? 0,
        totalGroupRankingPoints: totalRankingPoints,
      },
      messageStats: {
        totalMessagesTracked: totalMessages,
        observedGroupsCount: observedGroups.length,
        totalGamesPlayed: groupStatsRows.reduce((s, r) => s + r.gamesPlayed, 0),
        totalGamesWon: groupStatsRows.reduce((s, r) => s + r.gamesWon, 0),
      },
      subscription: {
        isVip: vipActive,
        tier: vipActive ? walletProfile?.vipTier || 'VIP' : 'Standard',
        expiresAt: walletProfile?.vipExpiresAt ? walletProfile.vipExpiresAt.toISOString() : null,
        unlimitedAccess: unlimitedActive,
      },
      permissions: {
        platformRole: webProfile?.role || 'member',
        unlimitedAccess: unlimitedActive,
        adminGroupRoles: observedGroups.filter((g) => g.isAdmin).length,
        canReceiveDm: tgUser?.canReceiveDm ?? false,
        webBroadcastQuotas: accountPermissions
          ? {
              canBroadcastGroups: accountPermissions.canBroadcastGroups,
              canBroadcastChannels: accountPermissions.canBroadcastChannels,
              canConnectDestinations: accountPermissions.canConnectDestinations,
              dailyBroadcastLimit: accountPermissions.dailyBroadcastLimit,
              maxRecipientsPerJob: accountPermissions.maxRecipientsPerJob,
            }
          : null,
      },
      observedGroups: observedGroups.map((g) => {
        const st = statByGroupId.get(g.groupId);
        return {
          groupId: g.groupId,
          title: g.groupTitle,
          username: g.groupUsername,
          status: g.status,
          isAdmin: g.isAdmin,
          messageCount: Math.max(g.messageCount, st?.messagesCount ?? 0),
          rankingPoints: st?.rankingPoints ?? 0,
          gamePoints: st?.gamePoints ?? 0,
          lastSeenAt: g.lastSeenAt,
        };
      }),
      commandUsage: {
        totalCommands,
        topCommands: cmdBreakdown.map((c) => ({
          command: c.command,
          category: c.category,
          count: toInt(c.count),
          lastUsedAt: c.lastUsedAt,
        })),
      },
      activityHistory: params.includePrivateDetails
        ? recentCommands.map((rc) => ({
            id: rc.id,
            command: rc.command,
            category: rc.category,
            status: rc.status,
            createdAt: rc.createdAt,
          }))
        : [],
      preferences: params.includePrivateDetails
        ? {
            language: prefs?.language || 'en',
            readNotifications: prefs?.readNotifications ?? true,
            dmOptIn: tgUser?.canReceiveDm ?? false,
          }
        : null,
      securityStatus: {
        isGloballyBlocked: tgUser?.isBlocked ?? false,
        blockReason: params.includePrivateDetails ? tgUser?.blockReason ?? null : null,
        activeWarningsCount: toInt(warnCountRow[0]?.cnt),
        activeGroupBansCount: toInt(banCountRow[0]?.cnt),
        activeFloodBlocksCount: toInt(floodBlockRow[0]?.cnt),
        statusLabel: tgUser?.isBlocked
          ? 'Globally Blocked'
          : toInt(banCountRow[0]?.cnt) > 0 || toInt(floodBlockRow[0]?.cnt) > 0
            ? 'Restricted'
            : toInt(warnCountRow[0]?.cnt) > 0
              ? 'Warned'
              : 'Good Standing',
      },
    },
  };
}

// ============================================================================
// 4. GROUP GROWTH ANALYTICS QUERIES
// ============================================================================

export async function buildGroupGrowthAnalytics(params: {
  groupId?: number | null;
  compareGroupId?: number | null;
  days?: number;
  isAdmin: boolean;
}) {
  const days = Math.min(90, Math.max(7, params.days || 30));
  const now = new Date();
  const periods = getPeriodKeysUtc(now);
  const minDateStr = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);

  const allGroups = await db
    .select()
    .from(groups)
    .where(eq(groups.isActive, true))
    .orderBy(desc(groups.allTimeScore), desc(groups.memberCount));

  const targetGroup =
    params.groupId && params.groupId > 0
      ? allGroups.find((g) => g.id === params.groupId) ?? null
      : null;

  const groupIds = targetGroup ? [targetGroup.id] : allGroups.map((g) => g.id);

  if (groupIds.length === 0) {
    return {
      ok: true,
      scope: targetGroup ? 'group' : 'platform',
      selectedGroup: null,
      groups: [],
      summary: {
        currentRecordedMembers: 0,
        baselineMembers: 0,
        netGrowth: 0,
        totalVerifiedJoins: 0,
        totalVerifiedLeaves: 0,
        joinsToday: 0,
        joinsThisWeek: 0,
        joinsThisMonth: 0,
        departuresTotal: 0,
        totalMessages: 0,
        trackedActiveMembers: 0,
        activeMemberPercentage: null as number | null,
        currentRank: null as number | null,
        previousRank: null as number | null,
        rankChange: null as number | null,
      },
      snapshots: [],
      dailySeries: [],
      weeklySeries: [],
      monthlySeries: [],
      groupComparison: [],
      topContributors: [],
      dataAvailability: {
        hasSnapshots: false,
        hasDailyData: false,
        hasWeeklyData: false,
        hasMonthlyData: false,
        note: 'No active verified groups registered yet.',
      },
    };
  }

  const [dailyRows, weeklyRows, monthlyRows, snapshotRows, topContribRows, observedActiveRow] =
    await Promise.all([
      db
        .select({
          scoreDate: dailyScores.scoreDate,
          joins: sql<number>`coalesce(sum(${dailyScores.verifiedJoins}), 0)::int`,
          leaves: sql<number>`coalesce(sum(${dailyScores.verifiedLeaves}), 0)::int`,
          messages: sql<number>`coalesce(sum(${dailyScores.messageCount}), 0)::int`,
          activeParticipants: sql<number>`coalesce(sum(${dailyScores.activeParticipants}), 0)::int`,
          score: sql<string>`coalesce(sum(${dailyScores.totalScore}), 0)::text`,
          spamBlocked: sql<number>`coalesce(sum(${dailyScores.rejectedSpamCount}), 0)::int`,
        })
        .from(dailyScores)
        .where(and(inArray(dailyScores.groupId, groupIds), gte(dailyScores.scoreDate, minDateStr)))
        .groupBy(dailyScores.scoreDate)
        .orderBy(dailyScores.scoreDate),
      db
        .select({
          scoreWeek: weeklyScores.scoreWeek,
          joins: sql<number>`coalesce(sum(${weeklyScores.verifiedJoins}), 0)::int`,
          leaves: sql<number>`coalesce(sum(${weeklyScores.verifiedLeaves}), 0)::int`,
          messages: sql<number>`coalesce(sum(${weeklyScores.messageCount}), 0)::int`,
          activeParticipants: sql<number>`coalesce(sum(${weeklyScores.activeParticipants}), 0)::int`,
          score: sql<string>`coalesce(sum(${weeklyScores.totalScore}), 0)::text`,
        })
        .from(weeklyScores)
        .where(inArray(weeklyScores.groupId, groupIds))
        .groupBy(weeklyScores.scoreWeek)
        .orderBy(weeklyScores.scoreWeek)
        .limit(12),
      db
        .select({
          scoreMonth: monthlyScores.scoreMonth,
          joins: sql<number>`coalesce(sum(${monthlyScores.verifiedJoins}), 0)::int`,
          leaves: sql<number>`coalesce(sum(${monthlyScores.verifiedLeaves}), 0)::int`,
          messages: sql<number>`coalesce(sum(${monthlyScores.messageCount}), 0)::int`,
          activeParticipants: sql<number>`coalesce(sum(${monthlyScores.activeParticipants}), 0)::int`,
          score: sql<string>`coalesce(sum(${monthlyScores.totalScore}), 0)::text`,
        })
        .from(monthlyScores)
        .where(inArray(monthlyScores.groupId, groupIds))
        .groupBy(monthlyScores.scoreMonth)
        .orderBy(monthlyScores.scoreMonth)
        .limit(12),
      targetGroup
        ? db
            .select({
              capturedAt: rankingSnapshots.capturedAt,
              memberCount: rankingSnapshots.memberCount,
              rank: rankingSnapshots.rank,
              totalScore: rankingSnapshots.totalScore,
              activeParticipants: rankingSnapshots.activeParticipants,
            })
            .from(rankingSnapshots)
            .where(and(eq(rankingSnapshots.groupId, targetGroup.id), eq(rankingSnapshots.periodType, 'all_time')))
            .orderBy(rankingSnapshots.capturedAt)
            .limit(40)
        : db
            .select({
              periodKey: rankingSnapshots.periodKey,
              capturedAt: sql<Date>`max(${rankingSnapshots.capturedAt})`,
              memberCount: sql<number>`coalesce(sum(${rankingSnapshots.memberCount}), 0)::int`,
              activeParticipants: sql<number>`coalesce(sum(${rankingSnapshots.activeParticipants}), 0)::int`,
              totalScore: sql<string>`coalesce(sum(${rankingSnapshots.totalScore}), 0)::text`,
            })
            .from(rankingSnapshots)
            .where(and(inArray(rankingSnapshots.groupId, groupIds), eq(rankingSnapshots.periodType, 'all_time')))
            .groupBy(rankingSnapshots.periodKey)
            .orderBy(sql`max(${rankingSnapshots.capturedAt})`)
            .limit(30),
      db
        .select({
          groupId: groupUserStats.groupId,
          groupTitle: groups.title,
          telegramUserId: groupUserStats.telegramUserId,
          firstName: groupUserStats.firstName,
          lastName: groupUserStats.lastName,
          username: groupUserStats.username,
          messagesCount: groupUserStats.messagesCount,
          rankingPoints: groupUserStats.rankingPoints,
          gamePoints: groupUserStats.gamePoints,
          lastActiveAt: groupUserStats.lastActiveAt,
        })
        .from(groupUserStats)
        .innerJoin(groups, eq(groups.id, groupUserStats.groupId))
        .where(inArray(groupUserStats.groupId, groupIds))
        .orderBy(
          desc(sql`${groupUserStats.rankingPoints} + ${groupUserStats.gamePoints}`),
          desc(groupUserStats.messagesCount)
        )
        .limit(15),
      db
        .select({
          cnt: sql<number>`count(distinct ${groupMembers.telegramUserId}) filter (where ${groupMembers.lastSeenAt} >= ${new Date(
            now.getTime() - 30 * 86_400_000
          )})::int`,
        })
        .from(groupMembers)
        .where(inArray(groupMembers.groupId, groupIds)),
    ]);

  const scopeGroups = targetGroup ? [targetGroup] : allGroups;
  const currentRecordedMembers = scopeGroups.reduce((s, g) => s + (g.memberCount || 0), 0);
  const baselineMembers = scopeGroups.reduce((s, g) => s + (g.baselineMemberCount || 0), 0);
  const totalVerifiedJoins = scopeGroups.reduce((s, g) => s + (g.totalVerifiedJoins || 0), 0);
  const totalVerifiedLeaves = scopeGroups.reduce((s, g) => s + (g.totalVerifiedLeaves || 0), 0);
  const totalMessages = dailyRows.reduce((s, d) => s + d.messages, 0);

  const todayRow = dailyRows.find((d) => d.scoreDate === periods.scoreDate);
  const thisWeekRow = weeklyRows.find((w) => w.scoreWeek === periods.scoreWeek);
  const thisMonthRow = monthlyRows.find((m) => m.scoreMonth === periods.scoreMonth);
  const trackedActiveMembers = toInt(observedActiveRow[0]?.cnt);
  const activeMemberPercentage =
    currentRecordedMembers > 0
      ? Number(Math.min(100, (trackedActiveMembers / currentRecordedMembers) * 100).toFixed(1))
      : null;

  const rankChange =
    targetGroup && targetGroup.allTimeRank && targetGroup.previousAllTimeRank
      ? targetGroup.previousAllTimeRank - targetGroup.allTimeRank
      : null;

  const compareIds = new Set<number>();
  if (targetGroup) compareIds.add(targetGroup.id);
  if (params.compareGroupId && params.compareGroupId > 0) compareIds.add(params.compareGroupId);
  for (const g of allGroups.slice(0, 8)) {
    compareIds.add(g.id);
  }

  const groupComparison = allGroups
    .filter((g) => compareIds.has(g.id))
    .slice(0, 8)
    .map((g) => ({
      id: g.id,
      title: g.title.slice(0, 26),
      fullTitle: g.title,
      memberCount: g.memberCount,
      netGrowth: g.totalVerifiedJoins - g.totalVerifiedLeaves,
      joins: g.totalVerifiedJoins,
      leaves: g.totalVerifiedLeaves,
      score: Number(toNum(g.allTimeScore).toFixed(2)),
      rank: g.allTimeRank,
      verifiedEvents: g.totalVerifiedEvents,
    }));

  const snapshots = snapshotRows.map((s) => ({
    capturedAt: s.capturedAt instanceof Date ? s.capturedAt.toISOString() : String(s.capturedAt),
    label: (s.capturedAt instanceof Date ? s.capturedAt.toISOString() : String(s.capturedAt)).slice(5, 16).replace('T', ' '),
    memberCount: s.memberCount,
    activeParticipants: s.activeParticipants,
    score: Number(toNum(s.totalScore).toFixed(2)),
    rank: 'rank' in s ? s.rank : null,
  }));

  return {
    ok: true,
    scope: targetGroup ? 'group' : 'platform',
    selectedGroup: targetGroup
      ? {
          id: targetGroup.id,
          title: targetGroup.title,
          username: targetGroup.username,
          memberCount: targetGroup.memberCount,
          allTimeRank: targetGroup.allTimeRank,
          previousAllTimeRank: targetGroup.previousAllTimeRank,
          level: targetGroup.level,
          xp: targetGroup.xp,
          allTimeScore: toNum(targetGroup.allTimeScore),
          botStatus: targetGroup.botStatus,
        }
      : null,
    groups: allGroups.map((g) => ({
      id: g.id,
      title: g.title,
      username: g.username,
      memberCount: g.memberCount,
      allTimeRank: g.allTimeRank,
    })),
    summary: {
      currentRecordedMembers,
      baselineMembers,
      netGrowth: totalVerifiedJoins - totalVerifiedLeaves,
      memberDeltaFromBaseline: currentRecordedMembers - baselineMembers,
      totalVerifiedJoins,
      totalVerifiedLeaves,
      joinsToday: todayRow?.joins ?? 0,
      leavesToday: todayRow?.leaves ?? 0,
      joinsThisWeek: thisWeekRow?.joins ?? 0,
      leavesThisWeek: thisWeekRow?.leaves ?? 0,
      joinsThisMonth: thisMonthRow?.joins ?? 0,
      leavesThisMonth: thisMonthRow?.leaves ?? 0,
      totalMessages,
      trackedActiveMembers,
      activeMemberPercentage,
      currentRank: targetGroup?.allTimeRank ?? null,
      previousRank: targetGroup?.previousAllTimeRank ?? null,
      rankChange,
    },
    snapshots,
    dailySeries: dailyRows.map((d) => ({
      date: d.scoreDate,
      joins: d.joins,
      leaves: d.leaves,
      netGrowth: d.joins - d.leaves,
      messages: d.messages,
      activeParticipants: d.activeParticipants,
      score: Number(toNum(d.score).toFixed(2)),
      spamBlocked: d.spamBlocked,
    })),
    weeklySeries: weeklyRows.map((w) => ({
      week: w.scoreWeek,
      joins: w.joins,
      leaves: w.leaves,
      netGrowth: w.joins - w.leaves,
      messages: w.messages,
      activeParticipants: w.activeParticipants,
      score: Number(toNum(w.score).toFixed(2)),
    })),
    monthlySeries: monthlyRows.map((m) => ({
      month: m.scoreMonth,
      joins: m.joins,
      leaves: m.leaves,
      netGrowth: m.joins - m.leaves,
      messages: m.messages,
      activeParticipants: m.activeParticipants,
      score: Number(toNum(m.score).toFixed(2)),
    })),
    groupComparison,
    topContributors: topContribRows.map((c, idx) => ({
      rank: idx + 1,
      groupId: c.groupId,
      groupTitle: c.groupTitle,
      maskedTelegramUserId: maskTelegramId(c.telegramUserId, params.isAdmin),
      telegramUserId: params.isAdmin ? c.telegramUserId : null,
      firstName: c.firstName,
      lastName: c.lastName,
      username: c.username,
      messagesCount: c.messagesCount,
      rankingPoints: c.rankingPoints,
      gamePoints: c.gamePoints,
      totalPoints: c.rankingPoints + c.gamePoints,
      lastActiveAt: c.lastActiveAt,
      avatarPath: buildAvatarPath(c.telegramUserId),
    })),
    dataAvailability: {
      hasSnapshots: snapshots.length > 0,
      hasDailyData: dailyRows.length > 0,
      hasWeeklyData: weeklyRows.length > 0,
      hasMonthlyData: monthlyRows.length > 0,
      note:
        snapshots.length === 0
          ? 'Historical member count snapshots accumulate automatically when ranking snapshots are captured (/refreshrank).'
          : 'All growth metrics and snapshots reflect real recorded PostgreSQL & Telegram Bot API updates.',
    },
  };
}

// ============================================================================
// 5. EXPRESS ROUTES (/api/info/*)
// ============================================================================

export function registerAdvancedInfoRoutes(app: express.Express): void {
  // 1. Advanced AI Information Dashboard API
  app.get('/api/info/ai', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const isAdmin = req.profile?.role === 'admin';
      const runProbe = String(req.query.probe || '') === 'true' && isAdmin;
      const page = Number(req.query.page) || 1;
      const limit = Number(req.query.limit) || 15;
      const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
      const modelFilter = typeof req.query.model === 'string' ? req.query.model : 'all';
      const channelFilter = typeof req.query.channel === 'string' ? req.query.channel : 'all';
      const search = typeof req.query.search === 'string' ? req.query.search : '';

      const payload = await buildAiInfoSnapshot({
        includeAdminDetails: isAdmin,
        runProbe,
        actorUid: req.user?.uid ?? null,
        page,
        limit,
        statusFilter,
        modelFilter,
        channelFilter,
        search,
      });
      res.json(payload);
    } catch (err) {
      console.error('[Info API] /api/info/ai error:', err);
      res.status(500).json({ error: 'Unable to load AI information metrics.' });
    }
  });

  // 2. Proxy Telegram User Profile Photo securely without leaking Bot Token or raw IDs
  app.get('/api/info/members/avatar/:telegramUserId', optionalAuth, async (req: AuthRequest, res: Response) => {
    try {
      const isAdmin = req.profile?.role === 'admin';
      const targetId = decodeOpaqueTelegramRef(String(req.params.telegramUserId || ''), isAdmin);
      if (!targetId) {
        res.status(400).json({ error: 'Invalid Telegram avatar reference.' });
        return;
      }
      const photo = await getTelegramUserProfilePhotoBuffer(targetId);
      if (!photo.ok) {
        res.status(404).json({ error: photo.error });
        return;
      }
      res.setHeader('Content-Type', photo.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(photo.buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to fetch Telegram profile photo.',
      });
    }
  });

  // 3. Advanced Group Member Information List
  app.get('/api/info/members', optionalAuth, async (req: AuthRequest, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const isAdmin = req.profile?.role === 'admin';
      const groupId = req.query.groupId && req.query.groupId !== 'all' ? Number(req.query.groupId) : null;
      const search = typeof req.query.search === 'string' ? req.query.search : '';
      const activityFilter = typeof req.query.activityFilter === 'string' ? req.query.activityFilter : 'all';
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'rank';
      const page = Number(req.query.page) || 1;
      const limit = Number(req.query.limit) || 20;

      const payload = await queryAdvancedMembers({
        isAdmin,
        groupId: groupId && Number.isInteger(groupId) ? groupId : null,
        search,
        activityFilter,
        sortBy,
        page,
        limit,
      });
      res.json(payload);
    } catch (err) {
      console.error('[Info API] /api/info/members error:', err);
      res.status(500).json({ error: 'Unable to load group member information.' });
    }
  });

  // 4. Single Group Member Profile Detail
  app.get('/api/info/members/:groupId/:telegramUserId', optionalAuth, async (req: AuthRequest, res: Response) => {
    try {
      const isAdmin = req.profile?.role === 'admin';
      const groupId = Number(req.params.groupId);
      const telegramUserId = decodeOpaqueTelegramRef(String(req.params.telegramUserId || ''), isAdmin);
      if (!Number.isInteger(groupId) || groupId <= 0 || !telegramUserId) {
        res.status(400).json({ error: 'Valid groupId and member reference are required.' });
        return;
      }
      const detail = await getAdvancedMemberDetail({ groupId, telegramUserId, isAdmin });
      if (!detail) {
        res.status(404).json({ error: 'Observed member record not found in this group.' });
        return;
      }
      res.json(detail);
    } catch (err) {
      console.error('[Info API] /api/info/members detail error:', err);
      res.status(500).json({ error: 'Unable to inspect member details.' });
    }
  });

  // 5. Advanced User Directory (Strictly Admin-Only for Privacy Protection)
  app.get('/api/info/users', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const search = typeof req.query.search === 'string' ? req.query.search : '';
      const filter = typeof req.query.filter === 'string' ? req.query.filter : 'all';
      const page = Number(req.query.page) || 1;
      const limit = Number(req.query.limit) || 20;

      const payload = await queryAdvancedUsers({ search, filter, page, limit });
      res.json(payload);
    } catch (err) {
      console.error('[Info API] /api/info/users error:', err);
      res.status(500).json({ error: 'Unable to load protected user directory.' });
    }
  });

  // 6. Single User Dossier (Admin OR Linked Self Only)
  app.get('/api/info/users/:telegramUserId', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const targetId = String(req.params.telegramUserId || '').trim();
      if (!/^\d{4,20}$/.test(targetId)) {
        res.status(400).json({ error: 'Invalid Telegram user ID.' });
        return;
      }
      const isAdmin = req.profile?.role === 'admin';
      const isSelf = req.profile?.telegramUserId === targetId;
      if (!isAdmin && !isSelf) {
        res.status(403).json({
          error: 'Private user details are restricted to authorized administrators or the account owner.',
        });
        return;
      }
      const detail = await getAdvancedUserDetail({
        telegramUserId: targetId,
        includePrivateDetails: true,
      });
      if (!detail) {
        res.status(404).json({ error: 'User record not found in system database.' });
        return;
      }
      res.json(detail);
    } catch (err) {
      console.error('[Info API] /api/info/users/:id error:', err);
      res.status(500).json({ error: 'Unable to load user profile dossier.' });
    }
  });

  // 7. Advanced Group Growth Analytics
  app.get('/api/info/growth', optionalAuth, async (req: AuthRequest, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const isAdmin = req.profile?.role === 'admin';
      const groupId = req.query.groupId && req.query.groupId !== 'all' ? Number(req.query.groupId) : null;
      const compareGroupId =
        req.query.compareGroupId && req.query.compareGroupId !== 'none'
          ? Number(req.query.compareGroupId)
          : null;
      const days = Number(req.query.days) || 30;

      const payload = await buildGroupGrowthAnalytics({
        groupId: groupId && Number.isInteger(groupId) ? groupId : null,
        compareGroupId: compareGroupId && Number.isInteger(compareGroupId) ? compareGroupId : null,
        days,
        isAdmin,
      });
      res.json(payload);
    } catch (err) {
      console.error('[Info API] /api/info/growth error:', err);
      res.status(500).json({ error: 'Unable to load group growth analytics.' });
    }
  });
}

// ============================================================================
// 6. TELEGRAM BOT HELPER RESOLVERS & 15 INFORMATION COMMANDS
// ============================================================================

async function resolveTelegramUserTarget(params: {
  rawArgsText: string;
  message: BroadcastCommandMessage;
}): Promise<{ telegramUserId: string; displayHint?: string } | null> {
  if (params.message.reply_to_message?.from?.id) {
    return {
      telegramUserId: String(params.message.reply_to_message.from.id),
      displayHint: params.message.reply_to_message.from.first_name,
    };
  }
  const arg = params.rawArgsText.trim().split(/\s+/)[0] || '';
  if (!arg) {
    if (params.message.from?.id) {
      return {
        telegramUserId: String(params.message.from.id),
        displayHint: params.message.from.first_name,
      };
    }
    return null;
  }
  const clean = arg.replace(/^@/, '');
  if (/^\d{4,20}$/.test(clean)) {
    return { telegramUserId: clean };
  }
  const [[tgRow], [memberRow], [profRow]] = await Promise.all([
    db
      .select({ telegramUserId: telegramUsers.telegramUserId, firstName: telegramUsers.firstName })
      .from(telegramUsers)
      .where(sql`lower(${telegramUsers.username}) = lower(${clean})`)
      .limit(1),
    db
      .select({ telegramUserId: groupMembers.telegramUserId, firstName: groupMembers.firstName })
      .from(groupMembers)
      .where(sql`lower(${groupMembers.username}) = lower(${clean})`)
      .limit(1),
    db
      .select({ telegramUserId: tgUserProfiles.telegramUserId, firstName: tgUserProfiles.firstName })
      .from(tgUserProfiles)
      .where(sql`lower(${tgUserProfiles.username}) = lower(${clean})`)
      .limit(1),
  ]);
  const found = tgRow || memberRow || profRow;
  return found ? { telegramUserId: found.telegramUserId, displayHint: found.firstName } : null;
}

async function resolveTargetGroup(params: {
  query: string;
  chat: BroadcastCommandMessage['chat'];
  ensureGroupRegistered?: (telegramChatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<typeof groups.$inferSelect | null> {
  const q = params.query.trim();
  const isGroup = params.chat.type === 'group' || params.chat.type === 'supergroup';
  if (!q) {
    if (isGroup) {
      if (params.ensureGroupRegistered) {
        const synced = await params.ensureGroupRegistered(String(params.chat.id));
        if (synced) return synced;
      }
      const [g] = await db
        .select()
        .from(groups)
        .where(eq(groups.telegramChatId, String(params.chat.id)))
        .limit(1);
      if (g) return g;
    }
    const [top] = await db
      .select()
      .from(groups)
      .where(eq(groups.isActive, true))
      .orderBy(desc(groups.allTimeScore), desc(groups.memberCount))
      .limit(1);
    return top ?? null;
  }

  const clean = q.replace(/^@/, '');
  if (/^-?\d+$/.test(clean)) {
    const [byChatId] = await db
      .select()
      .from(groups)
      .where(or(eq(groups.telegramChatId, clean), eq(groups.id, Number(clean) > 0 ? Number(clean) : -1))!)
      .limit(1);
    if (byChatId) return byChatId;
  }
  const [byName] = await db
    .select()
    .from(groups)
    .where(
      and(
        eq(groups.isActive, true),
        or(sql`lower(${groups.username}) = lower(${clean})`, ilike(groups.title, `%${clean}%`))!
      )
    )
    .limit(1);
  return byName ?? null;
}

async function isRequesterPlatformOrGroupAdmin(params: {
  userId?: number;
  username?: string;
  chatId: number | string;
  isGroup: boolean;
}): Promise<{ isPlatformAdmin: boolean; isGroupAdmin: boolean }> {
  if (!params.userId) return { isPlatformAdmin: false, isGroupAdmin: false };
  const [owner, actor, authAdmin, chatAdm] = await Promise.all([
    isBotOwner(params.userId),
    getTelegramActorContext(params.userId, params.username),
    isAuthorizedTelegramAdmin(String(params.userId), params.username),
    params.isGroup ? isTelegramChatAdministrator(params.chatId, params.userId).catch(() => ({ isAdmin: false })) : Promise.resolve({ isAdmin: false }),
  ]);
  const isPlatformAdmin = owner || actor.isAdmin || authAdmin.authorized;
  const isGroupAdmin = isPlatformAdmin || chatAdm.isAdmin;
  return { isPlatformAdmin, isGroupAdmin };
}

function buildTopContributorsCard(params: {
  groupTitle: string;
  groupId: number;
  rows: Array<{
    rank: number;
    firstName: string;
    username: string | null;
    messagesCount: number;
    rankingPoints: number;
    gamePoints: number;
  }>;
  page: number;
  totalPages: number;
}) {
  const pageSize = 8;
  const start = (params.page - 1) * pageSize;
  const slice = params.rows.slice(start, start + pageSize);
  const lines = slice.length
    ? slice.map((r) => {
        const medal = r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : `<b>#${r.rank}</b>`;
        const uname = r.username ? ` (@${escapeHtml(r.username)})` : '';
        const pts = r.rankingPoints + r.gamePoints;
        return `${medal} <b>${escapeHtml(r.firstName)}</b>${uname}\n   ↳ <b>${pts.toLocaleString()} pts</b> · ${r.messagesCount.toLocaleString()} msgs`;
      })
    : ['<i>No member contributions recorded for this group yet.</i>'];

  const safePage = Math.max(1, Math.min(params.totalPages, Math.floor(params.page) || 1));
  const prevPage = safePage > 1 ? safePage - 1 : params.totalPages;
  const nextPage = safePage < params.totalPages ? safePage + 1 : 1;
  const pagerRow: Array<{ text: string; callback_data: string }> =
    params.totalPages > 1
      ? [
          { text: '⏮ 1', callback_data: `advinfo:top:${params.groupId}:1` },
          { text: `⬅️ ${prevPage}`, callback_data: `advinfo:top:${params.groupId}:${prevPage}` },
          { text: `📄 ${safePage}/${params.totalPages}`, callback_data: `advinfo:noop:${safePage}:${params.totalPages}` },
          { text: `${nextPage} ➡️`, callback_data: `advinfo:top:${params.groupId}:${nextPage}` },
          { text: `${params.totalPages} ⏭`, callback_data: `advinfo:top:${params.groupId}:${params.totalPages}` },
        ]
      : [{ text: `📄 1/1`, callback_data: `advinfo:noop:1:1` }];

  return {
    text: formatBotCard({
      theme: 'ranking',
      title: `Top Contributors — ${params.groupTitle}`,
      statusBadge: `Page ${safePage}/${params.totalPages}`,
      lines,
      footer: 'Tracked strictly from verified group activity',
    }),
    replyMarkup: {
      inline_keyboard: [
        pagerRow,
        [
          { text: '🏠 Main Menu', callback_data: 'home:main' },
          { text: '✕ Close', callback_data: 'kui:close' },
        ],
      ],
    },
  };
}

export async function handleAdvancedInfoCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
  ensureGroupRegistered?: (telegramChatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const cmd = params.command.toLowerCase();
  const chatId = params.message.chat.id;
  const messageId = params.message.message_id;
  const isGroup = params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';
  const fromId = params.message.from?.id;

  const perms = await isRequesterPlatformOrGroupAdmin({
    userId: fromId,
    username: params.message.from?.username,
    chatId,
    isGroup,
  });

  let replyText = '';
  let replyMarkup: Record<string, unknown> | undefined;

  try {
    // ── AI INFORMATION COMMANDS (/aiinfo, /aistats, /aihealth) ──────────────
    if (cmd === 'aiinfo' || cmd === 'aistats' || cmd === 'aihealth') {
      const snap = await buildAiInfoSnapshot({
        includeAdminDetails: perms.isPlatformAdmin,
        runProbe: cmd === 'aihealth' && perms.isPlatformAdmin,
        limit: 5,
      });

      if (cmd === 'aiinfo') {
        const lines = [
          `• System: <b>${escapeHtml(snap.system.name)}</b> v<code>${snap.system.version}</code>`,
          `• Provider: <b>${escapeHtml(snap.system.provider)}</b>`,
          `• Models: <code>${escapeHtml(snap.system.primaryModel)}</code> (Fallback: <code>${escapeHtml(snap.system.fallbackModel)}</code>)`,
          `• Key Configured: <b>${snap.system.configured ? 'Yes' : 'No'}</b>`,
          `• Connection: <b>${escapeHtml(snap.connection.status.toUpperCase())}</b> (${escapeHtml(snap.connection.responseStatus)})`,
          `• Process Uptime: <b>${escapeHtml(snap.system.uptimeFormatted)}</b>`,
          `• Persona: <b>${escapeHtml(snap.system.personaName)}</b>`,
          '',
          '<b>Feature Availability:</b>',
          ...snap.featureAvailability.map(
            (f) => `${f.available ? '✅' : '⚠️'} ${escapeHtml(f.label)}: <i>${escapeHtml(f.detail)}</i>`
          ),
        ];
        replyText = formatBotCard({
          theme: 'ai',
          title: 'KRISH AI System Information',
          lines,
          footer: perms.isPlatformAdmin
            ? 'Use /aihealth for live probe · /aistats for telemetry'
            : 'Real server telemetry (no fabricated stats)',
        });
      } else if (cmd === 'aistats') {
        const m = snap.metrics;
        const tokText = m.tokenUsage.available
          ? `${m.tokenUsage.totalTokens?.toLocaleString() ?? 0} total (${m.tokenUsage.promptTokens?.toLocaleString() ?? 0} prompt / ${m.tokenUsage.candidatesTokens?.toLocaleString() ?? 0} output across ${m.tokenUsage.recordsWithTokens} calls)`
          : 'Unavailable (no token metadata recorded yet)';
        const lines = [
          `• Total Logged AI Requests: <b>${m.totalRequests.toLocaleString()}</b>`,
          `• Successful / Failed: <b>${m.successfulRequests.toLocaleString()}</b> / <b>${m.failedRequests.toLocaleString()}</b>`,
          `• Avg Response Time: <b>${m.avgResponseTimeMs !== null ? `${m.avgResponseTimeMs} ms` : 'Unavailable'}</b>`,
          `• Daily / Monthly Requests: <b>${m.dailyUsage.toLocaleString()}</b> / <b>${m.monthlyUsage.toLocaleString()}</b>`,
          `• Token Usage: <b>${escapeHtml(tokText)}</b>`,
          `• Last Success: <code>${formatUtcTimestamp(m.lastSuccessfulRequestAt)}</code>`,
          `• Web AI Sessions: <b>${m.webSessionsCount.toLocaleString()}</b> (${m.webMessagesCount.toLocaleString()} msgs)`,
        ];
        replyText = formatBotCard({
          theme: 'ai',
          title: 'AI Usage & Performance Statistics',
          lines,
        });
      } else {
        // /aihealth
        if (isGroup && !perms.isPlatformAdmin) {
          replyText = formatBotCard({
            theme: 'ai',
            title: 'AI Health Summary',
            lines: [
              `• API Key Configured: <b>${snap.system.configured ? 'Yes' : 'No'}</b>`,
              `• Status: <b>${escapeHtml(snap.connection.responseStatus)}</b>`,
              `• Uptime: <b>${escapeHtml(snap.system.uptimeFormatted)}</b>`,
              '<i>Live health probe & error diagnostics are restricted to Platform Administrators.</i>',
            ],
          });
        } else {
          const errLines = snap.diagnostics.recentErrors.slice(0, 3).map(
            (e) => `• <code>${formatUtcTimestamp(e.createdAt)}</code> [${escapeHtml(e.model)}] <code>${escapeHtml(e.errorCode || e.status)}</code>`
          );
          replyText = formatBotCard({
            theme: 'ai',
            title: 'AI Engine Live Health Diagnostics',
            lines: [
              `• Connection: <b>${escapeHtml(snap.connection.status.toUpperCase())}</b>`,
              `• Diagnostic Note: ${escapeHtml(snap.connection.note)}`,
              `• Probe Latency: <b>${snap.connection.lastProbeLatencyMs !== null ? `${snap.connection.lastProbeLatencyMs} ms` : 'Unavailable'}</b>`,
              `• Total Errors Logged: <b>${snap.diagnostics.errorCount}</b> (Quota: ${snap.metrics.errorBreakdown.quotaExhausted}, Timeout: ${snap.metrics.errorBreakdown.timeout})`,
              ...(errLines.length ? ['', '<b>Recent Errors:</b>', ...errLines] : ['• Recent Errors: <b>None recorded</b>']),
            ],
          });
        }
      }
    }

    // ── MEMBER INFORMATION COMMANDS (/memberinfo, /memberstats, /memberactivity) ──
    else if (cmd === 'memberinfo' || cmd === 'memberstats' || cmd === 'memberactivity') {
      const targetGroup = await resolveTargetGroup({
        query: '',
        chat: params.message.chat,
        ensureGroupRegistered: params.ensureGroupRegistered,
      });
      const targetUser = await resolveTelegramUserTarget({
        rawArgsText: params.rawArgsText,
        message: params.message,
      });
      if (!targetGroup || !targetUser) {
        replyText = formatBotCard({
          theme: 'moderation',
          title: 'Member Lookup Usage',
          lines: [
            `Run <code>/${cmd}</code> inside a verified group (optionally replying to a member or passing <code>@username</code> / user ID).`,
          ],
        });
      } else {
        const detail = await getAdvancedMemberDetail({
          groupId: targetGroup.id,
          telegramUserId: targetUser.telegramUserId,
          isAdmin: perms.isGroupAdmin,
        });
        if (!detail) {
          replyText = formatBotCard({
            theme: 'moderation',
            title: 'Member Record Not Found',
            lines: [
              `No recorded activity found yet for user <code>${maskTelegramId(targetUser.telegramUserId, perms.isGroupAdmin)}</code> in <b>${escapeHtml(targetGroup.title)}</b>.`,
              '<i>Members appear here after sending messages or interacting after the bot joined.</i>',
            ],
          });
        } else {
          const m = detail.member;
          if (cmd === 'memberinfo') {
            replyText = formatBotCard({
              theme: 'ranking',
              title: `Member Info — ${m.firstName}`,
              statusBadge: m.groupTitle,
              lines: [
                `• Name: <b>${escapeHtml([m.firstName, m.lastName].filter(Boolean).join(' '))}</b>`,
                `• Username: <b>${m.username ? `@${escapeHtml(m.username)}` : 'Unavailable'}</b>`,
                `• Telegram ID: <code>${escapeHtml(m.maskedTelegramUserId)}</code>${!perms.isGroupAdmin ? ' <i>(Masked)</i>' : ''}`,
                `• Status: <b>${escapeHtml(m.membershipStatus.toUpperCase())}</b>${m.isAdmin ? ' (Admin)' : ''}`,
                `• Rank Position: <b>#${m.rankPosition}</b> · Points: <b>${m.totalPoints.toLocaleString()} pts</b>`,
                `• Messages Tracked: <b>${m.messageCount.toLocaleString()}</b>`,
                `• Observed Since: <code>${formatUtcTimestamp(m.joinedOrFirstObservedAt)}</code>`,
                `• Last Seen: <code>${formatUtcTimestamp(m.lastSeenAt)}</code>`,
              ],
            });
          } else if (cmd === 'memberstats') {
            replyText = formatBotCard({
              theme: 'ranking',
              title: `Member Activity Stats — ${m.firstName}`,
              statusBadge: m.groupTitle,
              lines: [
                `• Group Rank: <b>#${m.rankPosition}</b> · Total Points: <b>${m.totalPoints.toLocaleString()}</b>`,
                `• Messages: <b>${m.messageCount.toLocaleString()}</b> (Ranking: ${m.rankingPoints}, Game: ${m.gamePoints})`,
                `• Activity (Today / 7d / 30d): <b>${m.dailyActivity}</b> / <b>${m.weeklyActivity}</b> / <b>${m.monthlyActivity}</b>`,
                `• Verified Events Accepted / Filtered: <b>${m.acceptedEvents}</b> / <b>${m.filteredEvents}</b>`,
                `• Games Played / Won: <b>${m.gamesPlayed}</b> / <b>${m.gamesWon}</b>`,
                `• Active Warnings: <b>${m.activeWarnings}</b>`,
              ],
            });
          } else {
            // /memberactivity
            const histLines = m.contributionHistory.slice(0, 8).map((h) => {
              const ts = formatUtcTimestamp(h.timestamp).slice(5, 16);
              return `• <code>${ts}</code> [${escapeHtml(h.eventType)}] +${h.pointsAwarded.toFixed(1)} pts`;
            });
            replyText = formatBotCard({
              theme: 'utility',
              title: `Member Contribution History — ${m.firstName}`,
              statusBadge: m.groupTitle,
              lines: [
                `• Daily / Weekly / Monthly Accepted Events: <b>${m.dailyActivity}</b> / <b>${m.weeklyActivity}</b> / <b>${m.monthlyActivity}</b>`,
                ...(histLines.length ? ['', '<b>Recent Contributions:</b>', ...histLines] : ['', '<i>No individual event entries recorded yet.</i>']),
              ],
            });
          }
        }
      }
    }

    // ── USER INFORMATION COMMANDS (/userinfo, /userstats, /userhistory) ────
    else if (cmd === 'userinfo' || cmd === 'userstats' || cmd === 'userhistory') {
      const targetUser = await resolveTelegramUserTarget({
        rawArgsText: params.rawArgsText,
        message: params.message,
      });

      if (!targetUser) {
        replyText = formatBotCard({
          theme: 'utility',
          title: `Usage — /${cmd}`,
          lines: [
            `Run <code>/${cmd}</code> directly for your own dossier, or reply / pass <code>@username</code> or user ID.`,
          ],
        });
      } else {
        const isSelf = fromId ? String(fromId) === targetUser.telegramUserId : false;
        const allowFullPrivate = perms.isPlatformAdmin || isSelf;
        if (!allowFullPrivate && (cmd === 'userhistory' || !perms.isGroupAdmin)) {
          replyText = formatBotCard({
            theme: 'moderation',
            title: 'Privacy Restriction',
            lines: [
              'Detailed personal activity & account history of other users is restricted to authorized administrators.',
              `Run <code>/${cmd}</code> without arguments to inspect your own account.`,
            ],
          });
        } else {
          const detail = await getAdvancedUserDetail({
            telegramUserId: targetUser.telegramUserId,
            includePrivateDetails: allowFullPrivate,
          });
          if (!detail) {
            replyText = formatBotCard({
              theme: 'utility',
              title: 'User Record Unavailable',
              lines: [
                'No interaction or ranking record exists yet for this Telegram account in KRISH GROUP RANKING PRO.',
              ],
            });
          } else {
            const u = detail.user;
            if (cmd === 'userinfo') {
              replyText = formatBotCard({
                theme: 'utility',
                title: `User Dossier — ${u.firstName}`,
                lines: [
                  `• Username: <b>${u.username ? `@${escapeHtml(u.username)}` : 'Unavailable'}</b>`,
                  `• System ID: <code>${escapeHtml(u.telegramUserId)}</code>`,
                  `• Registered Date: <code>${formatUtcTimestamp(u.systemRegisteredAt)}</code>`,
                  `• Global Rank: <b>${u.userRanking.globalXpRank ? `#${u.userRanking.globalXpRank}` : 'Unranked'}</b> · Lv.<b>${u.userRanking.level}</b> (${u.userRanking.xp.toLocaleString()} XP)`,
                  `• VIP / Premium: <b>${escapeHtml(u.subscription.tier)}</b>${u.subscription.expiresAt ? ` (Expires: ${formatUtcTimestamp(u.subscription.expiresAt).slice(0, 10)})` : ''}`,
                  `• Unlimited Access: <b>${u.permissions.unlimitedAccess ? 'Granted' : 'Standard'}</b>`,
                  `• Observed Groups: <b>${u.messageStats.observedGroupsCount}</b> · Tracked Msgs: <b>${u.messageStats.totalMessagesTracked.toLocaleString()}</b>`,
                  `• Security Status: <b>${escapeHtml(u.securityStatus.statusLabel)}</b> (${u.securityStatus.activeWarningsCount} warns)`,
                ],
              });
            } else if (cmd === 'userstats') {
              const topCmds = u.commandUsage.topCommands.slice(0, 5).map(
                (c) => `<code>/${escapeHtml(c.command)}</code> (${c.count})`
              );
              replyText = formatBotCard({
                theme: 'ranking',
                title: `User Statistics — ${u.firstName}`,
                lines: [
                  `• Total Messages: <b>${u.messageStats.totalMessagesTracked.toLocaleString()}</b>`,
                  `• Group Ranking Points: <b>${u.userRanking.totalGroupRankingPoints.toLocaleString()} pts</b>`,
                  `• Wallet: <b>${u.userRanking.coins.toLocaleString()} Coins</b> · Streak: <b>${u.userRanking.streakDays}d</b>`,
                  `• Commands Executed: <b>${u.commandUsage.totalCommands.toLocaleString()}</b>`,
                  ...(topCmds.length ? [`• Most Used: ${topCmds.join(', ')}`] : []),
                  `• Games Played / Won: <b>${u.messageStats.totalGamesPlayed}</b> / <b>${u.messageStats.totalGamesWon}</b>`,
                ],
              });
            } else {
              // /userhistory
              const histLines = u.activityHistory.slice(0, 10).map((h) => {
                const ts = formatUtcTimestamp(h.createdAt).slice(5, 16);
                return `• <code>${ts}</code> — <code>/${escapeHtml(h.command)}</code> [${escapeHtml(h.category)}]`;
              });
              replyText = formatBotCard({
                theme: 'utility',
                title: `User Interaction History — ${u.firstName}`,
                lines: [
                  `• Last Interaction: <code>${formatUtcTimestamp(u.lastInteractionAt)}</code>`,
                  ...(histLines.length
                    ? ['', '<b>Recent Bot Commands:</b>', ...histLines]
                    : ['', '<i>No command history entries logged yet.</i>']),
                ],
              });
            }
          }
        }
      }
    }

    // ── GROUP & GROWTH COMMANDS (/groupinfo, /groupstats, /groupgrowth, /groupactivity, /growthreport, /topcontributors) ──
    else {
      const targetGroup = await resolveTargetGroup({
        query: cmd === 'growthreport' ? '' : params.rawArgsText,
        chat: params.message.chat,
        ensureGroupRegistered: params.ensureGroupRegistered,
      });

      if (!targetGroup) {
        replyText = formatBotCard({
          theme: 'utility',
          title: 'Group Not Found',
          lines: [
            `Run <code>/${cmd}</code> inside a verified group or pass a registered group @username / ID.`,
          ],
        });
      } else {
        const growth = await buildGroupGrowthAnalytics({
          groupId: cmd === 'growthreport' && !isGroup ? null : targetGroup.id,
          days: 30,
          isAdmin: perms.isGroupAdmin,
        });

        if (cmd === 'groupinfo') {
          replyText = formatBotCard({
            theme: 'utility',
            title: `Group Information — ${targetGroup.title}`,
            lines: [
              `• Username: <b>${targetGroup.username ? `@${escapeHtml(targetGroup.username)}` : 'Private / None'}</b>`,
              `• Type: <b>${escapeHtml(targetGroup.chatType)}</b> · Category: <b>${escapeHtml(targetGroup.category)}</b>`,
              `• Members Recorded: <b>${targetGroup.memberCount.toLocaleString()}</b>`,
              `• Global Rank: <b>${targetGroup.allTimeRank ? `#${targetGroup.allTimeRank}` : 'Unranked'}</b> · Level <b>${targetGroup.level}</b>`,
              `• Bot Role: <b>${escapeHtml(targetGroup.botStatus)}</b> · Pin: <b>${targetGroup.canPinMessages ? 'Yes' : 'No'}</b> · Delete: <b>${targetGroup.canDeleteMessages ? 'Yes' : 'No'}</b>`,
              `• Tracked Since: <code>${formatUtcTimestamp(targetGroup.createdAt)}</code>`,
            ],
          });
        } else if (cmd === 'groupstats') {
          const s = growth.summary;
          replyText = formatBotCard({
            theme: 'ranking',
            title: `Group Statistics — ${targetGroup.title}`,
            lines: [
              `• Global Rank: <b>${s.currentRank ? `#${s.currentRank}` : 'Unranked'}</b>${s.rankChange ? ` (${s.rankChange > 0 ? `▲${s.rankChange}` : `▼${Math.abs(s.rankChange)}`})` : ''}`,
              `• Members: <b>${s.currentRecordedMembers.toLocaleString()}</b> (Net Growth: <b>${s.netGrowth >= 0 ? `+${s.netGrowth}` : s.netGrowth}</b>)`,
              `• Active Members (30d Observed): <b>${s.trackedActiveMembers.toLocaleString()}</b>${s.activeMemberPercentage !== null ? ` (${s.activeMemberPercentage}%)` : ''}`,
              `• Verified Messages (30d): <b>${s.totalMessages.toLocaleString()}</b>`,
              `• All-Time Score: <b>${toNum(targetGroup.allTimeScore).toFixed(2)} pts</b>`,
            ],
          });
        } else if (cmd === 'groupgrowth' || cmd === 'growthreport') {
          const s = growth.summary;
          const scopeLabel = cmd === 'growthreport' && !isGroup ? 'All Verified Groups' : targetGroup.title;
          const recentDays = growth.dailySeries.slice(-5).reverse().map(
            (d) => `• <code>${d.date}</code>: +${d.joins} joins / -${d.leaves} leaves (<b>${d.messages}</b> msgs)`
          );
          replyText = formatBotCard({
            theme: 'ranking',
            title: `${cmd === 'growthreport' ? 'Verified Growth Report' : 'Group Growth Analytics'} — ${scopeLabel}`,
            lines: [
              `• Current Recorded Members: <b>${s.currentRecordedMembers.toLocaleString()}</b> (Baseline: ${s.baselineMembers.toLocaleString()})`,
              `• Net Growth (Joins - Departures): <b>${s.netGrowth >= 0 ? `+${s.netGrowth}` : s.netGrowth}</b> (+${s.totalVerifiedJoins} / -${s.totalVerifiedLeaves})`,
              `• New Members (Day / Week / Month): <b>+${s.joinsToday}</b> / <b>+${s.joinsThisWeek}</b> / <b>+${s.joinsThisMonth}</b>`,
              `• Active Member Share: <b>${s.activeMemberPercentage !== null ? `${s.activeMemberPercentage}%` : 'Unavailable'}</b>`,
              ...(recentDays.length ? ['', '<b>Recent Daily Trend:</b>', ...recentDays] : ['', `<i>${escapeHtml(growth.dataAvailability.note)}</i>`]),
            ],
          });
        } else if (cmd === 'groupactivity') {
          const recentDays = growth.dailySeries.slice(-7).reverse().map(
            (d) => `• <code>${d.date}</code>: <b>${d.messages}</b> msgs · <b>${d.activeParticipants}</b> active · <b>${d.spamBlocked}</b> spam blocked`
          );
          replyText = formatBotCard({
            theme: 'utility',
            title: `Group Activity (Last 7 Days) — ${targetGroup.title}`,
            lines: [
              `• 30-Day Messages: <b>${growth.summary.totalMessages.toLocaleString()}</b> · Observed Active: <b>${growth.summary.trackedActiveMembers.toLocaleString()}</b>`,
              ...(recentDays.length ? ['', ...recentDays] : ['', '<i>No daily activity logs captured yet.</i>']),
            ],
          });
        } else {
          // /topcontributors
          const pageSize = 8;
          const totalPages = Math.max(1, Math.ceil(growth.topContributors.length / pageSize));
          const card = buildTopContributorsCard({
            groupTitle: targetGroup.title,
            groupId: targetGroup.id,
            rows: growth.topContributors,
            page: 1,
            totalPages,
          });
          replyText = card.text;
          replyMarkup = card.replyMarkup;
        }
      }
    }

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: messageId,
      parseMode: 'HTML',
      text: replyText,
      replyMarkup,
    });

    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: `advinfo:${cmd}`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  } catch (err) {
    console.error(`[Advanced Info Bot] Error handling /${cmd}:`, err);
    const errSend = await sendTelegramMessage({
      chatId,
      replyToMessageId: messageId,
      parseMode: 'HTML',
      text: `<blockquote>⚠️ Unable to complete <code>/${escapeHtml(cmd)}</code> due to a server query error.</blockquote>`,
    });
    return {
      handled: errSend.ok,
      failed: !errSend.ok,
      reason: `advinfo_error:${cmd}`,
      command: cmd,
      replyMessageId: errSend.ok ? errSend.messageId : undefined,
    };
  }
}

export async function handleAdvancedInfoCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('advinfo:')) {
    return { handled: false, reason: 'not_advinfo_callback' };
  }
  const parts = data.split(':');
  const action = parts[1];
  const chatId = callback.message?.chat.id ?? callback.from?.id;
  const messageId = callback.message?.message_id ?? 0;
  const inlineMessageId = callback.inline_message_id;

  if (chatId === undefined && !inlineMessageId) {
    await answerTelegramCallbackQuery(callback.id, 'Could not locate chat context.', false);
    return { handled: true, reason: 'advinfo_invalid_callback' };
  }

  if (action === 'noop') {
    const cur = parts[2] || '1';
    const tot = parts[3] || '1';
    await answerTelegramCallbackQuery(callback.id, `Page ${cur}/${tot}`);
    return { handled: true, reason: 'advinfo_noop' };
  }

  if (action === 'top') {
    const groupId = Number(parts[2]);
    const page = Math.max(1, Number(parts[3]) || 1);
    const [grp] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
    if (!grp) {
      await answerTelegramCallbackQuery(callback.id, 'Group no longer found.', true);
      return { handled: true, reason: 'advinfo_group_missing' };
    }
    const growth = await buildGroupGrowthAnalytics({ groupId, isAdmin: false });
    const totalPages = Math.max(1, Math.ceil(growth.topContributors.length / 8));
    const safePage = Math.min(page, totalPages);
    const card = buildTopContributorsCard({
      groupTitle: grp.title,
      groupId,
      rows: growth.topContributors,
      page: safePage,
      totalPages,
    });
    const edited = await editTelegramMessageText({
      chatId,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: card.text,
      replyMarkup: card.replyMarkup,
    });
    if (!edited && chatId !== undefined) {
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        text: card.text,
        replyMarkup: card.replyMarkup,
      });
    }
    await answerTelegramCallbackQuery(callback.id, `Page ${safePage}/${totalPages}`);
    return { handled: true, reason: 'advinfo_top_paginated' };
  }

  await answerTelegramCallbackQuery(callback.id, 'Action unavailable.', false);
  return { handled: true, reason: 'advinfo_unknown_action' };
}
