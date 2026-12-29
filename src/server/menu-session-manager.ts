/**
 * KRISH GROUP RANKING PRO — Persistent Multi-User Menu Session & Recovery Manager
 *
 * Replaces ephemeral in-memory menu assumptions with:
 * - PostgreSQL-backed session persistence (30-day sliding TTL, survives bot restarts)
 * - Per-user & per-message isolation (independent history & state in DMs and groups)
 * - Safe callback_data reconstruction even if a menu predates session storage
 * - Friendly recovery card ("୨୧ Your menu needs refreshing.") with working Refresh + Main Menu buttons
 */

import { AsyncLocalStorage } from 'async_hooks';
import { eq } from 'drizzle-orm';
import { db, withDbRetry } from '../db/index.ts';
import { systemSettings } from '../db/schema.ts';

export const MENU_SESSION_STORAGE_KEY = 'telegram_menu_sessions_v1';
export const MENU_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30-day sliding TTL
const MAX_STORED_MENU_SESSIONS = 2500;
const MAX_HISTORY_DEPTH = 15;

export interface MenuSessionRecord {
  key: string;
  chatId: string;
  messageId: number;
  ownerUserId: string;
  isGroup: boolean;
  currentRoute: string;
  historyStack: string[];
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
}

interface MenuSessionStoreData {
  sessions: Record<string, MenuSessionRecord>;
  updatedAt: string;
}

export interface CallbackDeliveryContext {
  chatId: string;
  originalMessageId?: number;
  actingUserId: string;
  isGroup: boolean;
  /** When User B clicks User A's personal menu in a group, force a new personal reply instead of mutating User A's message. */
  spawnNewForOriginalMessage: boolean;
  /** Route associated with this callback interaction so newly sent messages become owned by actingUserId. */
  activeRoute: string;
  /** Captured messageId if a replacement personal menu was sent. */
  spawnedMessageId?: number;
}

const callbackDeliveryStorage = new AsyncLocalStorage<CallbackDeliveryContext>();

export function runWithCallbackDeliveryContext<T>(
  ctx: CallbackDeliveryContext,
  fn: () => Promise<T>
): Promise<T> {
  return callbackDeliveryStorage.run(ctx, fn);
}

export function getActiveCallbackDeliveryContext(): CallbackDeliveryContext | null {
  return callbackDeliveryStorage.getStore() ?? null;
}

let memoryCache: Map<string, MenuSessionRecord> | null = null;
let loadPromise: Promise<Map<string, MenuSessionRecord>> | null = null;
let persistChain: Promise<void> = Promise.resolve();

export function buildMenuSessionKey(chatId: string | number, messageId: number): string {
  return `${String(chatId)}:${messageId}`;
}

function pruneExpiredAndOverflow(map: Map<string, MenuSessionRecord>, nowMs = Date.now()): boolean {
  let changed = false;
  for (const [k, rec] of map.entries()) {
    const expMs = Date.parse(rec.expiresAt);
    if (Number.isFinite(expMs) && expMs < nowMs) {
      map.delete(k);
      changed = true;
    }
  }
  if (map.size > MAX_STORED_MENU_SESSIONS) {
    const sorted = Array.from(map.entries()).sort((a, b) => {
      const aTs = Date.parse(a[1].lastActiveAt) || 0;
      const bTs = Date.parse(b[1].lastActiveAt) || 0;
      return aTs - bTs;
    });
    const toRemove = sorted.length - MAX_STORED_MENU_SESSIONS;
    for (let i = 0; i < toRemove; i++) {
      map.delete(sorted[i][0]);
      changed = true;
    }
  }
  return changed;
}

async function ensureSessionsLoaded(): Promise<Map<string, MenuSessionRecord>> {
  if (memoryCache) return memoryCache;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    const map = new Map<string, MenuSessionRecord>();
    try {
      const [row] = await withDbRetry(() =>
        db
          .select()
          .from(systemSettings)
          .where(eq(systemSettings.settingKey, MENU_SESSION_STORAGE_KEY))
          .limit(1)
      );
      const val = row?.settingValue as Partial<MenuSessionStoreData> | null | undefined;
      if (val && val.sessions && typeof val.sessions === 'object') {
        for (const [key, rec] of Object.entries(val.sessions)) {
          if (
            rec &&
            typeof rec === 'object' &&
            typeof rec.chatId === 'string' &&
            typeof rec.messageId === 'number' &&
            typeof rec.ownerUserId === 'string'
          ) {
            map.set(key, {
              key,
              chatId: rec.chatId,
              messageId: rec.messageId,
              ownerUserId: rec.ownerUserId,
              isGroup: Boolean(rec.isGroup),
              currentRoute: typeof rec.currentRoute === 'string' ? rec.currentRoute : 'home:main',
              historyStack: Array.isArray(rec.historyStack)
                ? rec.historyStack.filter((x): x is string => typeof x === 'string').slice(-MAX_HISTORY_DEPTH)
                : [],
              createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : new Date().toISOString(),
              lastActiveAt:
                typeof rec.lastActiveAt === 'string' ? rec.lastActiveAt : new Date().toISOString(),
              expiresAt:
                typeof rec.expiresAt === 'string'
                  ? rec.expiresAt
                  : new Date(Date.now() + MENU_SESSION_TTL_MS).toISOString(),
            });
          }
        }
        pruneExpiredAndOverflow(map);
      }
    } catch (err) {
      console.warn('[MenuSession] Could not preload sessions from PostgreSQL (continuing cleanly):', err);
    }
    memoryCache = map;
    loadPromise = null;
    return map;
  })();

  return loadPromise;
}

/**
 * Clears ONLY the in-memory session cache (simulating or accompanying process restart verification)
 * without touching PostgreSQL persistence.
 */
export function resetMenuSessionMemoryCacheForTest(): void {
  memoryCache = null;
  loadPromise = null;
}

async function persistSessionsSnapshot(map: Map<string, MenuSessionRecord>): Promise<void> {
  pruneExpiredAndOverflow(map);
  const payload: MenuSessionStoreData = {
    sessions: Object.fromEntries(map.entries()),
    updatedAt: new Date().toISOString(),
  };

  persistChain = persistChain
    .then(async () => {
      await withDbRetry(() =>
        db
          .insert(systemSettings)
          .values({
            settingKey: MENU_SESSION_STORAGE_KEY,
            settingValue: payload as unknown as Record<string, unknown>,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: systemSettings.settingKey,
            set: {
              settingValue: payload as unknown as Record<string, unknown>,
              updatedAt: new Date(),
            },
          })
      );
    })
    .catch((err) => {
      console.warn('[MenuSession] Failed persisting menu sessions:', err);
    });

  await persistChain;
}

export async function getMenuSession(
  chatId: string | number,
  messageId: number
): Promise<MenuSessionRecord | null> {
  if (!messageId || messageId <= 0) return null;
  const map = await ensureSessionsLoaded();
  const key = buildMenuSessionKey(chatId, messageId);
  const hit = map.get(key) || null;
  if (!hit) return null;

  const expMs = Date.parse(hit.expiresAt);
  if (Number.isFinite(expMs) && expMs < Date.now()) {
    map.delete(key);
    return null;
  }
  return hit;
}

export async function registerOrUpdateMenuSession(params: {
  chatId: string | number;
  messageId: number;
  ownerUserId: string | number;
  isGroup: boolean;
  route: string;
  pushHistory?: boolean;
  persistImmediately?: boolean;
}): Promise<MenuSessionRecord | null> {
  if (!params.messageId || params.messageId <= 0) return null;
  const map = await ensureSessionsLoaded();
  const key = buildMenuSessionKey(params.chatId, params.messageId);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresIso = new Date(nowMs + MENU_SESSION_TTL_MS).toISOString();
  const ownerStr = String(params.ownerUserId);

  const existing = map.get(key);
  const historyStack = existing ? [...existing.historyStack] : [];

  if (
    params.pushHistory !== false &&
    existing &&
    existing.currentRoute &&
    existing.currentRoute !== params.route &&
    !params.route.includes(':noop:') &&
    params.route !== 'menu:back' &&
    params.route !== 'kui:back' &&
    params.route !== 'ux:back' &&
    params.route !== 'cmdexp:back'
  ) {
    if (historyStack[historyStack.length - 1] !== existing.currentRoute) {
      historyStack.push(existing.currentRoute);
      if (historyStack.length > MAX_HISTORY_DEPTH) {
        historyStack.splice(0, historyStack.length - MAX_HISTORY_DEPTH);
      }
    }
  }

  const updated: MenuSessionRecord = {
    key,
    chatId: String(params.chatId),
    messageId: params.messageId,
    ownerUserId: existing?.ownerUserId || ownerStr,
    isGroup: params.isGroup,
    currentRoute: params.route,
    historyStack,
    createdAt: existing?.createdAt || nowIso,
    lastActiveAt: nowIso,
    expiresAt: expiresIso,
  };

  map.set(key, updated);
  if (params.persistImmediately !== false) {
    await persistSessionsSnapshot(map);
  }
  return updated;
}

export async function popMenuSessionHistory(params: {
  chatId: string | number;
  messageId: number;
  fallbackRoute?: string;
}): Promise<string> {
  const map = await ensureSessionsLoaded();
  const key = buildMenuSessionKey(params.chatId, params.messageId);
  const existing = map.get(key);
  if (!existing || existing.historyStack.length === 0) {
    return params.fallbackRoute || 'home:main';
  }
  const prevRoute = existing.historyStack.pop() || params.fallbackRoute || 'home:main';
  const nowMs = Date.now();
  existing.currentRoute = prevRoute;
  existing.lastActiveAt = new Date(nowMs).toISOString();
  existing.expiresAt = new Date(nowMs + MENU_SESSION_TTL_MS).toISOString();
  map.set(key, existing);
  await persistSessionsSnapshot(map);
  return prevRoute;
}

export async function deleteMenuSession(chatId: string | number, messageId: number): Promise<void> {
  if (!messageId || messageId <= 0) return;
  const map = await ensureSessionsLoaded();
  const key = buildMenuSessionKey(chatId, messageId);
  if (map.delete(key)) {
    await persistSessionsSnapshot(map);
  }
}

/**
 * Determines whether a callback action operates on a user's personal navigation menu
 * (where in group chats another user clicking it should open their own personal menu copy
 * instead of hijacking the original opener's message) vs a shared interactive card/game/poll/admin toggle.
 */
export function isPersonalNavigationCallback(data: string): boolean {
  const d = (data || '').trim();
  if (!d) return false;

  // Shared group interactions or explicit delete/admin actions never spawn duplicates
  if (
    d === 'ux:battle:join' ||
    d === 'ux:close' ||
    d === 'kui:close' ||
    d === 'kui:settings' ||
    d === 'home:settings' ||
    d.startsWith('ux:adm:') ||
    d.startsWith('cfg:') ||
    d.startsWith('gset:') ||
    d.startsWith('kmod:') ||
    d.startsWith('aiquiz:') ||
    d.startsWith('qz:') ||
    d.startsWith('snev:') ||
    d.startsWith('appr:') ||
    d.startsWith('uev:') ||
    d.startsWith('usec:') ||
    d.startsWith('usup:') ||
    d.startsWith('ug:') ||
    d.startsWith('hm:') ||
    d.startsWith('cricket:') ||
    d.startsWith('bc:') ||
    d.startsWith('owner:') ||
    d.startsWith('ap:') ||
    d.startsWith('ads:') ||
    d.startsWith('emj:') ||
    d.startsWith('tag:') ||
    d.startsWith('ch:') ||
    d.startsWith('gl:') ||
    d.startsWith('krx:') ||
    d.startsWith('xl4:') ||
    d.startsWith('xsg:') ||
    d.startsWith('xe3:') ||
    d.startsWith('pay:') ||
    d.startsWith('adm:') ||
    d.startsWith('myset:') ||
    d.startsWith('tr:') ||
    d.startsWith('ps:') ||
    d.startsWith('vi:') ||
    d.startsWith('iris:') ||
    d.startsWith('alexa:') ||
    d.startsWith('smg:') ||
    d.startsWith('arx:') ||
    d.startsWith('snp:') ||
    d.startsWith('nsfwg:') ||
    d.startsWith('stb:') ||
    d.startsWith('cnt:') ||
    d.startsWith('vsb:') ||
    d.startsWith('rbst:') ||
    d.startsWith('rtier:') ||
    d.startsWith('rduel:') ||
    d.startsWith('rset:')
  ) {
    return false;
  }

  return (
    d.startsWith('ux:') ||
    d.startsWith('home:') ||
    d.startsWith('kui:') ||
    d.startsWith('dir:') ||
    d.startsWith('ahelp:') ||
    d.startsWith('cmdexp:') ||
    d.startsWith('allcmd:') ||
    d.startsWith('menu:') ||
    d.startsWith('menu_cat:') ||
    d === 'start_view' ||
    d === 'promo_view' ||
    d.startsWith('sub_') ||
    d.startsWith('lb:') ||
    d === 'arena:home' ||
    d === 'ai:summary:leaderboard' ||
    d.startsWith('tu:') ||
    d.startsWith('tgrp:') ||
    d.startsWith('rk:') ||
    d.startsWith('tg:') ||
    d.startsWith('uinfo:') ||
    d.startsWith('advinfo:') ||
    d.startsWith('econ:')
  );
}

/**
 * Standard Step 6 recovery payload when a menu genuinely cannot be restored.
 */
export function buildMenuRefreshRecoveryPayload(detailHint?: string): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const text = [
    '<blockquote>',
    '୨୧ <b>Your menu needs refreshing.</b>',
    '',
    detailHint
      ? `✧ <i>${detailHint.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</i>`
      : '✧ <i>Tap <b>Refresh Menu</b> or <b>Main Menu</b> below to continue right away.</i>',
    '</blockquote>',
  ].join('\n');

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: '🔄 Refresh Menu', callback_data: 'menu:refresh' },
        { text: '🏠 Main Menu', callback_data: 'home:main' },
      ],
    ],
  };

  return { text, replyMarkup };
}
