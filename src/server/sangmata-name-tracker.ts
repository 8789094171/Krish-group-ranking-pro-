/**
 * KRISH GROUP RANKING PRO — SangMata Name & Username History Tracker
 * (/sg, /sangmata, /namehistory)
 *
 * Automatically records real Telegram first_name, last_name, and @username changes
 * in PostgreSQL (system_settings ledger + username reverse index) with zero fake data
 * and zero runtime DDL. Group admins can optionally enable live change alerts.
 */

import { eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { groupMembers, systemSettings, telegramUsers, tgUserProfiles } from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatKawaiiCard } from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  editTelegramMessageText,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';

export const SANGMATA_COMMANDS = new Set<string>(['sg', 'sangmata', 'namehistory']);

interface IdentitySnapshot {
  firstName: string;
  lastName: string;
  username: string;
}

interface StoredHistoryEntry {
  firstName: string;
  lastName: string;
  username: string;
  changedFields: string;
  groupChatId: string | null;
  recordedAt: string;
}

interface StoredUserHistoryDoc {
  latest: IdentitySnapshot;
  entries: StoredHistoryEntry[];
}

interface SangmataGroupConfig {
  alertsEnabled: boolean;
  updatedAt: string;
}

const ALERT_KEY_PREFIX = 'sangmata_group_cfg:';
const USER_HISTORY_PREFIX = 'sangmata_user:';
const USERNAME_INDEX_PREFIX = 'sangmata_uname:';
const ALERT_CACHE_TTL_MS = 15_000;
const MAX_SNAPSHOT_CACHE = 10_000;
const MAX_STORED_ENTRIES_PER_USER = 50;

const latestSnapshotCache = new Map<string, IdentitySnapshot>();
const groupAlertCache = new Map<string, { cfg: SangmataGroupConfig; expiresAt: number }>();

async function isSangmataAdmin(params: {
  chatId: string;
  userId?: number;
  username?: string;
  senderChatId?: number;
}): Promise<boolean> {
  if (!params.userId) return false;
  if (params.userId === 1087968824 && params.senderChatId && String(params.senderChatId) === params.chatId) {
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

function formatFullName(firstName: string, lastName: string): string {
  const full = `${firstName || ''} ${lastName || ''}`.trim();
  return full || '(empty)';
}

function setCachedSnapshot(userId: string, snap: IdentitySnapshot): void {
  if (latestSnapshotCache.size >= MAX_SNAPSHOT_CACHE) {
    const oldest = latestSnapshotCache.keys().next().value;
    if (oldest) latestSnapshotCache.delete(oldest);
  }
  latestSnapshotCache.set(userId, snap);
}

async function loadUserHistoryDoc(userId: string): Promise<StoredUserHistoryDoc | null> {
  try {
    const [row] = await db
      .select({ value: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, `${USER_HISTORY_PREFIX}${userId}`))
      .limit(1);
    const val = row?.value as Partial<StoredUserHistoryDoc> | undefined;
    if (!val || !Array.isArray(val.entries)) return null;
    return {
      latest: val.latest || {
        firstName: val.entries[0]?.firstName || '',
        lastName: val.entries[0]?.lastName || '',
        username: val.entries[0]?.username || '',
      },
      entries: val.entries,
    };
  } catch {
    return null;
  }
}

export async function getSangmataGroupConfig(chatId: string): Promise<SangmataGroupConfig> {
  const cleanId = String(chatId).trim();
  const cached = groupAlertCache.get(cleanId);
  if (cached && cached.expiresAt > Date.now()) return cached.cfg;
  try {
    const [row] = await db
      .select({ value: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, `${ALERT_KEY_PREFIX}${cleanId}`))
      .limit(1);
    const v = row?.value as Partial<SangmataGroupConfig> | undefined;
    const cfg: SangmataGroupConfig = {
      alertsEnabled: Boolean(v?.alertsEnabled),
      updatedAt: typeof v?.updatedAt === 'string' ? v.updatedAt : new Date().toISOString(),
    };
    groupAlertCache.set(cleanId, { cfg, expiresAt: Date.now() + ALERT_CACHE_TTL_MS });
    return cfg;
  } catch {
    return { alertsEnabled: false, updatedAt: new Date().toISOString() };
  }
}

export async function saveSangmataGroupConfig(
  chatId: string,
  alertsEnabled: boolean
): Promise<SangmataGroupConfig> {
  const cleanId = String(chatId).trim();
  const cfg: SangmataGroupConfig = {
    alertsEnabled,
    updatedAt: new Date().toISOString(),
  };
  const settingKey = `${ALERT_KEY_PREFIX}${cleanId}`;
  await db
    .insert(systemSettings)
    .values({ settingKey, settingValue: cfg, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: cfg, updatedAt: new Date() },
    });
  groupAlertCache.set(cleanId, { cfg, expiresAt: Date.now() + ALERT_CACHE_TTL_MS });
  return cfg;
}

export function diffIdentitySnapshots(
  prev: IdentitySnapshot | null,
  curr: IdentitySnapshot
): string[] {
  if (!prev) return ['initial'];
  const changed: string[] = [];
  if (prev.firstName !== curr.firstName) changed.push('first_name');
  if (prev.lastName !== curr.lastName) changed.push('last_name');
  if (prev.username !== curr.username) changed.push('username');
  return changed;
}

export async function observeUserIdentityForSangmata(params: {
  userId: number | string;
  firstName?: string;
  lastName?: string;
  username?: string;
  chatId?: string;
  isBot?: boolean;
  suppressAlert?: boolean;
}): Promise<void> {
  if (params.isBot) return;
  const uid = String(params.userId || '').trim();
  if (!/^\d{3,20}$/.test(uid)) return;

  const curr: IdentitySnapshot = {
    firstName: String(params.firstName || '').trim().slice(0, 128),
    lastName: String(params.lastName || '').trim().slice(0, 128),
    username: String(params.username || '').trim().replace(/^@/, '').slice(0, 64),
  };

  if (!curr.firstName && !curr.lastName && !curr.username) return;

  // Fast path: unchanged against in-memory snapshot (0 DB cost)
  const memPrev = latestSnapshotCache.get(uid);
  if (
    memPrev &&
    memPrev.firstName === curr.firstName &&
    memPrev.lastName === curr.lastName &&
    memPrev.username === curr.username
  ) {
    return;
  }

  const existingDoc = await loadUserHistoryDoc(uid);
  const prev: IdentitySnapshot | null = existingDoc?.latest || memPrev || null;

  const changed = diffIdentitySnapshots(prev, curr);
  setCachedSnapshot(uid, curr);
  if (changed.length === 0) return;

  const nowIso = new Date().toISOString();
  const nextEntry: StoredHistoryEntry = {
    firstName: curr.firstName,
    lastName: curr.lastName,
    username: curr.username,
    changedFields: changed.join(','),
    groupChatId: params.chatId ? String(params.chatId) : null,
    recordedAt: nowIso,
  };
  const nextEntries = [nextEntry, ...(existingDoc?.entries || [])].slice(
    0,
    MAX_STORED_ENTRIES_PER_USER
  );
  const nextDoc: StoredUserHistoryDoc = {
    latest: curr,
    entries: nextEntries,
  };

  try {
    await db
      .insert(systemSettings)
      .values({
        settingKey: `${USER_HISTORY_PREFIX}${uid}`,
        settingValue: nextDoc,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: systemSettings.settingKey,
        set: { settingValue: nextDoc, updatedAt: new Date() },
      });

    if (curr.username) {
      await db
        .insert(systemSettings)
        .values({
          settingKey: `${USERNAME_INDEX_PREFIX}${curr.username.toLowerCase()}`,
          settingValue: { userId: uid, firstName: curr.firstName, updatedAt: nowIso },
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: systemSettings.settingKey,
          set: {
            settingValue: { userId: uid, firstName: curr.firstName, updatedAt: nowIso },
            updatedAt: new Date(),
          },
        });
    }
  } catch (err) {
    console.warn('[SangMata] Failed to persist user history:', err instanceof Error ? err.message : err);
    return;
  }

  // Send live group alert only if admin enabled /sangmata alerts on
  if (params.suppressAlert || !params.chatId || !prev || changed[0] === 'initial') return;
  const gCfg = await getSangmataGroupConfig(params.chatId);
  if (!gCfg.alertsEnabled) return;

  const lines: string[] = [`User ID: <code>${escapeHtml(uid)}</code>`];
  if (changed.includes('first_name') || changed.includes('last_name')) {
    lines.push(
      `Name: <s>${escapeHtml(formatFullName(prev.firstName, prev.lastName))}</s> → <b>${escapeHtml(formatFullName(curr.firstName, curr.lastName))}</b>`
    );
  }
  if (changed.includes('username')) {
    const oldUn = prev.username ? `@${escapeHtml(prev.username)}` : '(none)';
    const newUn = curr.username ? `@${escapeHtml(curr.username)}` : '(none)';
    lines.push(`Username: ${oldUn} → <b>${newUn}</b>`);
  }

  const sent = await sendTelegramMessage({
    chatId: params.chatId,
    parseMode: 'HTML',
    text: formatKawaiiCard({
      theme: 'security',
      title: 'IDENTITY CHANGE ALERT',
      statusBadge: 'TRACKED',
      lines,
    }),
  }).catch(() => null);

  if (sent && sent.ok && sent.messageId) {
    setTimeout(() => {
      void deleteTelegramMessage({ chatId: params.chatId!, messageId: sent.messageId }).catch(() => {});
    }, 25_000).unref?.();
  }
}

async function resolveTargetUserId(
  message: BroadcastCommandMessage,
  args: string[]
): Promise<{ userId: string | null; label: string }> {
  const replyFrom = message.reply_to_message?.from;
  if (replyFrom?.id) {
    return {
      userId: String(replyFrom.id),
      label: replyFrom.first_name || replyFrom.username || String(replyFrom.id),
    };
  }

  const rawArg = (args[0] || '').trim();
  if (/^\d{4,20}$/.test(rawArg)) {
    const doc = await loadUserHistoryDoc(rawArg);
    if (doc) {
      return {
        userId: rawArg,
        label: doc.latest.firstName || (doc.latest.username ? `@${doc.latest.username}` : rawArg),
      };
    }
    return { userId: rawArg, label: rawArg };
  }

  if (rawArg.startsWith('@') && rawArg.length > 2) {
    const uname = rawArg.slice(1).toLowerCase();
    try {
      const [unameIdx] = await db
        .select({ value: systemSettings.settingValue })
        .from(systemSettings)
        .where(eq(systemSettings.settingKey, `${USERNAME_INDEX_PREFIX}${uname}`))
        .limit(1);
      const uVal = unameIdx?.value as { userId?: string; firstName?: string } | undefined;
      if (uVal?.userId) {
        return { userId: String(uVal.userId), label: uVal.firstName || rawArg };
      }

      const [memberRow] = await db
        .select({ uid: groupMembers.telegramUserId, firstName: groupMembers.firstName })
        .from(groupMembers)
        .where(sql`LOWER(${groupMembers.username}) = ${uname}`)
        .limit(1);
      if (memberRow?.uid) {
        return { userId: String(memberRow.uid), label: memberRow.firstName || rawArg };
      }

      const [tgUser] = await db
        .select({ uid: telegramUsers.telegramUserId, firstName: telegramUsers.firstName })
        .from(telegramUsers)
        .where(sql`LOWER(${telegramUsers.username}) = ${uname}`)
        .limit(1);
      if (tgUser?.uid) {
        return { userId: String(tgUser.uid), label: tgUser.firstName || rawArg };
      }

      const [prof] = await db
        .select({ uid: tgUserProfiles.telegramUserId, firstName: tgUserProfiles.firstName })
        .from(tgUserProfiles)
        .where(sql`LOWER(${tgUserProfiles.username}) = ${uname}`)
        .limit(1);
      if (prof?.uid) {
        return { userId: String(prof.uid), label: prof.firstName || rawArg };
      }
    } catch {
      // fall through
    }
    return { userId: null, label: rawArg };
  }

  if (message.from?.id) {
    return {
      userId: String(message.from.id),
      label: message.from.first_name || message.from.username || String(message.from.id),
    };
  }
  return { userId: null, label: 'Unknown' };
}

async function buildHistoryCard(
  userId: string,
  label: string,
  chatId: string,
  isGroup: boolean
): Promise<{ text: string; replyMarkup: Record<string, unknown> }> {
  const doc = await loadUserHistoryDoc(userId);
  const rows = (doc?.entries || []).slice(0, 12);

  const gCfg = isGroup ? await getSangmataGroupConfig(chatId) : { alertsEnabled: false, updatedAt: '' };
  const resolvedLabel =
    rows[0]?.firstName ? formatFullName(rows[0].firstName, rows[0].lastName) : label;

  const lines: string[] = [
    `User: <b>${escapeHtml(resolvedLabel)}</b> · ID: <code>${escapeHtml(userId)}</code>`,
    `Recorded Snapshots: <b>${rows.length}</b>`,
  ];

  if (rows.length === 0) {
    lines.push('No recorded name/username history yet for this user.');
  } else {
    rows.forEach((r, idx) => {
      const dateStr = String(r.recordedAt || '').slice(0, 10) || 'today';
      const fullName = formatFullName(r.firstName, r.lastName);
      const uname = r.username ? `@${r.username}` : 'no username';
      const tag = r.changedFields === 'initial' ? 'Initial' : r.changedFields.replace(/,/g, '+');
      lines.push(
        `${idx + 1}. <code>${dateStr}</code> — <b>${escapeHtml(fullName)}</b> (${escapeHtml(uname)}) [${escapeHtml(tag)}]`
      );
    });
  }

  if (isGroup) {
    lines.push(`Group Alerts: <b>${gCfg.alertsEnabled ? '🟢 ON' : '🔴 OFF'}</b>`);
    lines.push('Admin toggle: <code>/sangmata alerts on|off</code>');
  }

  const inlineRows: Array<Array<{ text: string; callback_data: string }>> = [];
  if (isGroup) {
    inlineRows.push([
      {
        text: gCfg.alertsEnabled ? '🔕 Disable Alerts' : '🔔 Enable Alerts',
        callback_data: `smg:notify:${gCfg.alertsEnabled ? 'off' : 'on'}:${userId}`,
      },
      { text: '🔄 Refresh', callback_data: `smg:refresh:${userId}` },
    ]);
  } else {
    inlineRows.push([{ text: '🔄 Refresh', callback_data: `smg:refresh:${userId}` }]);
  }

  return {
    text: formatKawaiiCard({
      theme: 'security',
      title: 'NAME & USERNAME HISTORY',
      statusBadge: 'SANGMATA',
      lines,
      footer: 'Tracks real observed Telegram name & username changes.',
    }),
    replyMarkup: { inline_keyboard: inlineRows },
  };
}

export async function handleSangmataCommand(params: {
  command: string;
  args: string[];
  message: BroadcastCommandMessage;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const chatId = String(params.message.chat.id);
  const isGroup =
    params.message.chat.type === 'group' || params.message.chat.type === 'supergroup';
  const fromId = params.message.from?.id;
  const sub = (params.args[0] || '').toLowerCase();
  const arg1 = (params.args[1] || '').toLowerCase();

  // Always record sender + replied user synchronously before reading history
  if (params.message.from?.id) {
    await observeUserIdentityForSangmata({
      userId: params.message.from.id,
      firstName: params.message.from.first_name,
      lastName: params.message.from.last_name,
      username: params.message.from.username,
      chatId: isGroup ? chatId : undefined,
      isBot: params.message.from.is_bot,
    }).catch(() => {});
  }
  if (params.message.reply_to_message?.from?.id) {
    const rFrom = params.message.reply_to_message.from;
    await observeUserIdentityForSangmata({
      userId: rFrom.id,
      firstName: rFrom.first_name,
      lastName: rFrom.last_name,
      username: rFrom.username,
      chatId: isGroup ? chatId : undefined,
      isBot: rFrom.is_bot,
      suppressAlert: true,
    }).catch(() => {});
  }

  // Admin alert toggle: /sangmata alerts on|off
  if (sub === 'alerts' || sub === 'alert' || sub === 'notify') {
    if (!isGroup) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: params.message.message_id,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'security',
          title: 'SANGMATA ALERTS',
          statusBadge: 'GROUP ONLY',
          lines: ['Run <code>/sangmata alerts on|off</code> inside a Telegram group.'],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'sg_alerts_group_only',
        command: params.command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const allowed = await isSangmataAdmin({
      chatId,
      userId: fromId,
      username: params.message.from?.username,
      senderChatId: params.message.sender_chat?.id,
    });
    if (!allowed) {
      const sent = await sendTelegramMessage({
        chatId,
        replyToMessageId: params.message.message_id,
        parseMode: 'HTML',
        text: formatKawaiiCard({
          theme: 'error',
          title: 'ADMIN ONLY',
          statusBadge: 'RESTRICTED',
          lines: ['Only Group Admins can toggle SangMata identity-change alerts.'],
        }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'sg_admin_only',
        command: params.command,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const current = await getSangmataGroupConfig(chatId);
    const nextEnabled =
      arg1 === 'off' || arg1 === 'disable'
        ? false
        : arg1 === 'on' || arg1 === 'enable'
          ? true
          : !current.alertsEnabled;
    await saveSangmataGroupConfig(chatId, nextEnabled);

    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: params.message.message_id,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'security',
        title: 'SANGMATA ALERTS UPDATED',
        statusBadge: nextEnabled ? 'ON' : 'OFF',
        lines: [
          `Name & Username Change Alerts: <b>${nextEnabled ? '🟢 ENABLED' : '🔴 DISABLED'}</b>`,
          'History tracking stays active automatically in PostgreSQL.',
          'Check anyone anytime: <code>/sg</code> (reply, @username, or ID)',
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            {
              text: nextEnabled ? '🔕 Disable Alerts' : '🔔 Enable Alerts',
              callback_data: `smg:notify:${nextEnabled ? 'off' : 'on'}:${fromId || ''}`,
            },
          ],
        ],
      },
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: `sg_alerts_${nextEnabled ? 'on' : 'off'}`,
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  // History lookup
  const target = await resolveTargetUserId(params.message, params.args);
  if (!target.userId) {
    const sent = await sendTelegramMessage({
      chatId,
      replyToMessageId: params.message.message_id,
      parseMode: 'HTML',
      text: formatKawaiiCard({
        theme: 'security',
        title: 'USER NOT FOUND',
        statusBadge: 'SANGMATA',
        lines: [
          `No history found yet for <b>${escapeHtml(target.label)}</b>.`,
          'Tip: Reply directly to their message with <code>/sg</code> or pass numeric ID.',
        ],
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: 'sg_not_found',
      command: params.command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  const card = await buildHistoryCard(target.userId, target.label, chatId, isGroup);
  const sent = await sendTelegramMessage({
    chatId,
    replyToMessageId: params.message.message_id,
    parseMode: 'HTML',
    text: card.text,
    replyMarkup: card.replyMarkup,
  });

  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: 'sg_history',
    command: params.command,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function handleSangmataCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = String(callback.data || '');
  const chatId = callback.message?.chat?.id ? String(callback.message.chat.id) : '';
  const messageId = callback.message?.message_id;
  const userId = callback.from?.id;
  const isGroup =
    callback.message?.chat?.type === 'group' || callback.message?.chat?.type === 'supergroup';

  if (!chatId || !userId) {
    await answerTelegramCallbackQuery(callback.id, 'Chat unavailable.', true);
    return { handled: false, failed: true, reason: 'smg_cb_unavailable' };
  }

  if (data.startsWith('smg:notify:')) {
    const allowed = await isSangmataAdmin({
      chatId,
      userId,
      username: callback.from?.username,
    });
    if (!allowed) {
      await answerTelegramCallbackQuery(callback.id, 'Only Group Admins can toggle alerts.', true);
      return { handled: true, failed: false, reason: 'smg_cb_admin_only' };
    }
    const parts = data.split(':');
    const enable = parts[2] === 'on';
    const targetUid = parts[3] && /^\d{3,20}$/.test(parts[3]) ? parts[3] : String(userId);
    await saveSangmataGroupConfig(chatId, enable);
    await answerTelegramCallbackQuery(
      callback.id,
      enable ? 'Name change alerts enabled' : 'Name change alerts disabled',
      false
    );
    if (messageId) {
      const card = await buildHistoryCard(
        targetUid,
        targetUid === String(userId) ? callback.from?.first_name || targetUid : `User ${targetUid}`,
        chatId,
        isGroup
      );
      await editTelegramMessageText({
        chatId,
        messageId,
        text: card.text,
        parseMode: 'HTML',
        replyMarkup: card.replyMarkup,
      }).catch(() => {});
    }
    return { handled: true, failed: false, reason: `smg_cb_notify_${enable}` };
  }

  if (data.startsWith('smg:refresh:')) {
    const targetUid = data.slice('smg:refresh:'.length);
    if (!/^\d{3,20}$/.test(targetUid)) {
      await answerTelegramCallbackQuery(callback.id, 'Invalid user ID.', true);
      return { handled: true, failed: false, reason: 'smg_cb_invalid' };
    }
    await answerTelegramCallbackQuery(callback.id, 'History refreshed', false);
    if (messageId) {
      const card = await buildHistoryCard(targetUid, `User ${targetUid}`, chatId, isGroup);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: card.text,
        parseMode: 'HTML',
        replyMarkup: card.replyMarkup,
      }).catch(() => {});
    }
    return { handled: true, failed: false, reason: 'smg_cb_refresh' };
  }

  await answerTelegramCallbackQuery(callback.id, 'Updated', false);
  return { handled: true, failed: false, reason: 'smg_cb_noop' };
}
