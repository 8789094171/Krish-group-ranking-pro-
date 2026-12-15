/**
 * KRISH GROUP RANKING PRO — Shared Persistent Store, Rate Limiter, Audit & Helpers
 * Stores structured records safely in PostgreSQL (`system_settings` with atomic transactions
 * + read-only/transactional queries over existing tables) without altering existing rankings.
 */

import crypto from 'crypto';
import { and, desc, eq, ilike, sql } from 'drizzle-orm';
import { createPool, db } from '../db/index.ts';
import {
  activityEvents,
  auditLogs,
  groups,
  groupMembers,
  tgUserProfiles,
} from '../db/schema.ts';
import { systemSettings } from '../db/schema.ts';
import { getActiveBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import { hashTelegramActorId, isTelegramChatAdministrator } from './telegram.ts';

export const KAWAII_EXPANSION_FOOTER = '╰━━〔 ꒰ঌ KRISH PRO EXPANSION ໒꒱ 〕━━╯';

export function formatKawaiiCard(
  title: string,
  lines: Array<string | false | null | undefined>,
  tag = 'LIVE ✨'
): string {
  const clean = lines.filter((l): l is string => typeof l === 'string');
  return [
    `╭━━〔 ୨୧ <b>${escapeHtml(title)}</b> · <code>${escapeHtml(tag)}</code> ୨୧ 〕━━╮`,
    ...clean.map((l) => (l === '' ? '│' : `│ ${l}`)),
    KAWAII_EXPANSION_FOOTER,
  ].join('\n');
}

export function sanitizePlainInput(raw: unknown, maxLen = 400): string {
  return String(raw ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export async function getExpJson<T>(key: string): Promise<T | null> {
  try {
    const [row] = await db
      .select({ value: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, key))
      .limit(1);
    if (row?.value === undefined || row?.value === null) return null;
    if (typeof row.value === 'string') {
      try {
        return JSON.parse(row.value) as T;
      } catch {
        return row.value as unknown as T;
      }
    }
    return row.value as T;
  } catch {
    return null;
  }
}

export async function setExpJson(key: string, value: unknown): Promise<void> {
  const payload = (value === undefined ? {} : value) as Record<string, unknown>;
  await db
    .insert(systemSettings)
    .values({
      settingKey: key,
      settingValue: payload,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: payload,
        updatedAt: new Date(),
      },
    });
}

export async function deleteExpKey(key: string): Promise<boolean> {
  const res = await db
    .delete(systemSettings)
    .where(eq(systemSettings.settingKey, key))
    .returning({ key: systemSettings.settingKey });
  return res.length > 0;
}

export async function listExpByPrefix<T>(
  prefix: string,
  limit = 150
): Promise<Array<{ key: string; value: T; updatedAt: Date }>> {
  const rows = await db
    .select({
      key: systemSettings.settingKey,
      value: systemSettings.settingValue,
      updatedAt: systemSettings.updatedAt,
    })
    .from(systemSettings)
    .where(ilike(systemSettings.settingKey, `${prefix.replace(/[%_]/g, '\\$&')}%`))
    .orderBy(desc(systemSettings.updatedAt))
    .limit(limit);

  const out: Array<{ key: string; value: T; updatedAt: Date }> = [];
  for (const r of rows) {
    try {
      const parsed =
        typeof r.value === 'string' ? (JSON.parse(r.value) as T) : (r.value as T);
      out.push({ key: r.key, value: parsed, updatedAt: r.updatedAt });
    } catch {
      // ignore corrupted entry
    }
  }
  return out;
}

/**
 * Atomic PostgreSQL sequence allocator using system_settings counter row.
 */
export async function nextExpSeqId(seqKey: string, startAt = 1001): Promise<string> {
  const pool = createPool();
  const res = await pool.query<{ val: string }>(
    `INSERT INTO system_settings (setting_key, setting_value, updated_at)
     VALUES ($1, to_jsonb($2::bigint), NOW())
     ON CONFLICT (setting_key)
     DO UPDATE SET
       setting_value = to_jsonb((COALESCE(NULLIF(system_settings.setting_value #>> '{}', ''), $3)::bigint + 1)),
       updated_at = NOW()
     RETURNING (system_settings.setting_value #>> '{}') AS val`,
    [seqKey, startAt, String(startAt - 1)]
  );
  return String(res.rows[0]?.val || crypto.randomInt(10000, 99999));
}

/**
 * Atomic compare-and-update inside a PostgreSQL transaction with row-level FOR UPDATE lock.
 * Used to guarantee duplicate-claim protection, transactional payouts & store redemptions.
 */
export async function updateExpJsonTransactional<T, R>(
  key: string,
  defaultValue: T,
  mutator: (current: T) => { next?: T; result: R; commit: boolean }
): Promise<R> {
  return db.transaction(async (tx) => {
    const poolRes = await tx.execute(
      sql`SELECT setting_value FROM system_settings WHERE setting_key = ${key} FOR UPDATE`
    );
    const existingRaw = (poolRes.rows[0] as { setting_value?: unknown } | undefined)?.setting_value;
    let current: T = defaultValue;
    if (existingRaw !== undefined && existingRaw !== null) {
      if (typeof existingRaw === 'string') {
        try {
          current = JSON.parse(existingRaw) as T;
        } catch {
          current = defaultValue;
        }
      } else {
        current = existingRaw as T;
      }
    }
    const { next, result, commit } = mutator(current);
    if (commit && next !== undefined) {
      const payload = next as unknown as Record<string, unknown>;
      await tx
        .insert(systemSettings)
        .values({ settingKey: key, settingValue: payload, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: systemSettings.settingKey,
          set: { settingValue: payload, updatedAt: new Date() },
        });
    }
    return result;
  });
}

// Per-user anti-abuse rate limiter (in-memory sliding window + deterministic response)
const actionRateLimits = new Map<string, number[]>();

export function checkExpansionRateLimit(
  scope: string,
  userId: string | number,
  maxActions = 5,
  windowMs = 60_000
): { allowed: boolean; retryAfterSec: number } {
  const key = `${scope}:${String(userId)}`;
  const now = Date.now();
  const prev = (actionRateLimits.get(key) || []).filter((ts) => now - ts < windowMs);
  if (prev.length >= maxActions) {
    const oldest = prev[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    actionRateLimits.set(key, prev);
    return { allowed: false, retryAfterSec };
  }
  prev.push(now);
  actionRateLimits.set(key, prev);
  return { allowed: true, retryAfterSec: 0 };
}

export function clearExpansionRuntimeCaches(): void {
  actionRateLimits.clear();
}

export async function recordExpansionAudit(params: {
  actorTelegramId: string | number;
  action: string;
  targetType: string;
  targetId: string;
  status?: 'success' | 'rejected' | 'error';
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      actorUid: `tg:${String(params.actorTelegramId)}`,
      actorEmail: null,
      action: params.action.slice(0, 120),
      targetType: params.targetType.slice(0, 64),
      targetId: params.targetId.slice(0, 120),
      status: params.status || 'success',
      details: params.details || null,
      createdAt: new Date(),
    });
  } catch {
    // Non-blocking audit insert
  }
}

export async function verifyGroupAdminAccess(params: {
  chatId: string | number;
  userId: number;
  username?: string;
  senderChatId?: number | string;
}): Promise<boolean> {
  const plat = await isAuthorizedTelegramAdmin(params.userId, params.username);
  if (plat.authorized) return true;

  // Anonymous Group Admin check
  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === String(params.chatId)
  ) {
    return true;
  }

  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture?.simulatedMemberStatus) {
    return (
      activeCtx.dryRunCapture.simulatedMemberStatus === 'administrator' ||
      activeCtx.dryRunCapture.simulatedMemberStatus === 'creator'
    );
  }

  const tgAdmin = await isTelegramChatAdministrator(params.chatId, params.userId).catch(() => ({
    isAdmin: false,
  }));
  return Boolean(tgAdmin.isAdmin);
}

export async function getUserProfileSnapshot(userId: string | number): Promise<{
  profile: typeof tgUserProfiles.$inferSelect | null;
  activityCount: number;
  groupCount: number;
}> {
  const uid = String(userId);
  const actorHash = hashTelegramActorId(uid);
  const [[profile], [actRow], [grpRow]] = await Promise.all([
    db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, uid)).limit(1),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(activityEvents)
      .where(eq(activityEvents.actorHash, actorHash)),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(groupMembers)
      .where(eq(groupMembers.telegramUserId, uid)),
  ]);
  return {
    profile: profile ?? null,
    activityCount: Number(actRow?.cnt ?? 0),
    groupCount: Number(grpRow?.cnt ?? 0),
  };
}

export async function getGroupSnapshotByChatId(
  chatId: string | number
): Promise<typeof groups.$inferSelect | null> {
  const [g] = await db
    .select()
    .from(groups)
    .where(eq(groups.telegramChatId, String(chatId)))
    .limit(1);
  return g ?? null;
}

export interface UserPreferencesRecord {
  telegramUserId: string;
  theme: 'sakura' | 'cyber' | 'royal' | 'emerald' | 'sunset';
  accentColor: string;
  avatarFrame: 'sakura_ring' | 'gold_halo' | 'cyber_hex' | 'crystal_wing';
  avatarBadge: string;
  avatarTitle: string;
  avatarAura: string;
  coarseRegion?: string;
  notifyRankAlerts: boolean;
  notifyQuestAlerts: boolean;
  notifyEventAlerts: boolean;
  digestHourUtc: number;
  lastNotifySentAt?: string;
  updatedAt: string;
}

export function buildDefaultUserPrefs(userId: string | number): UserPreferencesRecord {
  return {
    telegramUserId: String(userId),
    theme: 'sakura',
    accentColor: '#F472B6',
    avatarFrame: 'sakura_ring',
    avatarBadge: 'STAR',
    avatarTitle: 'Ranked Explorer',
    avatarAura: '#A78BFA',
    notifyRankAlerts: true,
    notifyQuestAlerts: true,
    notifyEventAlerts: true,
    digestHourUtc: 14,
    updatedAt: new Date().toISOString(),
  };
}

export async function getUserPreferencesRecord(userId: string | number): Promise<UserPreferencesRecord> {
  const saved = await getExpJson<UserPreferencesRecord>(`exp_user_prefs:${String(userId)}`);
  return saved ? { ...buildDefaultUserPrefs(userId), ...saved } : buildDefaultUserPrefs(userId);
}

export async function saveUserPreferencesRecord(prefs: UserPreferencesRecord): Promise<void> {
  prefs.updatedAt = new Date().toISOString();
  await setExpJson(`exp_user_prefs:${prefs.telegramUserId}`, prefs);
}

export async function resolveTargetTelegramUser(params: {
  argToken?: string;
  replyFrom?: { id: number; first_name?: string; username?: string };
  fallbackUser: { id: number; first_name?: string; username?: string };
}): Promise<{ id: string; name: string; username?: string | null } | null> {
  if (params.replyFrom?.id) {
    return {
      id: String(params.replyFrom.id),
      name: params.replyFrom.first_name || params.replyFrom.username || String(params.replyFrom.id),
      username: params.replyFrom.username ?? null,
    };
  }
  const raw = (params.argToken || '').trim();
  if (!raw) {
    return {
      id: String(params.fallbackUser.id),
      name: params.fallbackUser.first_name || params.fallbackUser.username || String(params.fallbackUser.id),
      username: params.fallbackUser.username ?? null,
    };
  }
  if (/^\d{5,20}$/.test(raw)) {
    const [p] = await db
      .select()
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, raw))
      .limit(1);
    return {
      id: raw,
      name: p?.firstName || p?.username || `User ${raw}`,
      username: p?.username ?? null,
    };
  }
  if (raw.startsWith('@')) {
    const uname = raw.slice(1).toLowerCase();
    const [p] = await db
      .select()
      .from(tgUserProfiles)
      .where(ilike(tgUserProfiles.username, uname))
      .limit(1);
    if (p) {
      return {
        id: p.telegramUserId,
        name: p.firstName || p.username || raw,
        username: p.username,
      };
    }
    const [m] = await db
      .select()
      .from(groupMembers)
      .where(and(ilike(groupMembers.username, uname)))
      .limit(1);
    if (m) {
      return {
        id: m.telegramUserId,
        name: m.firstName || m.username || raw,
        username: m.username,
      };
    }
    return null;
  }
  return null;
}
