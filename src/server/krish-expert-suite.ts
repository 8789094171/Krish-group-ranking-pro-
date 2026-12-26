/**
 * KRISH GROUP RANKING PRO — Advanced, Basic & Expert Group Commands Suite
 *
 * Implements:
 * - Warn & Delete: /delwarn, /logdel
 * - User & Admin Utilities: /me, /send, /intervention, /infopvt, /geturl, /inactives [days]
 * - Pinned Messages: /pin [message] (bot sends & pins), /editpin, /delpin, /repin, /pinned
 * - Lists & Growth Analytics: /list (group msg counts in DM), /list roles (special roles in DM),
 *   /graphic (real PNG chart via sharp), /trend (growth stats card)
 *
 * Preserves existing /warn, /unwarn, /warns, /del, /settings, /ban, /unban, /mute, /unmute,
 * /kick, /info, /staff, reply-based /pin, and DM whisper /list.
 */

import crypto from 'crypto';
import sharp from 'sharp';
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groupApprovals,
  groupEventLogs,
  groupLogConfig,
  groupMembers,
  groupSettings,
  groupUserStats,
  groupWarnings,
  groups,
  systemSettings,
  tgGroupSecurityConfig,
  tgUserProfiles,
} from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import { getAllAuthorizedTelegramAdminIds, isAuthorizedTelegramAdmin } from './broadcast.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import { getOrCreateSecurityProConfig } from './krish-security-pro.ts';
import { logModerationAction } from './message-retention.ts';
import {
  answerTelegramCallbackQuery,
  banTelegramChatMember,
  deleteTelegramMessage,
  editTelegramMessageText,
  exportTelegramChatInviteLink,
  getTelegramChatAdministrators,
  getTelegramChatInfo,
  getTelegramChatMember,
  getTelegramChatMemberCount,
  getVerifiedBotInfo,
  isTelegramChatAdministrator,
  pinTelegramChatMessage,
  restrictTelegramChatMember,
  sendTelegramMessage,
  sendTelegramPhoto,
  unpinTelegramChatMessage,
} from './telegram.ts';

// ============================================================
// COMMAND SET
// ============================================================

export const EXPERT_SUITE_COMMANDS = new Set<string>([
  'delwarn',
  'logdel',
  'me',
  'send',
  'intervention',
  'infopvt',
  'geturl',
  'inactives',
  'pin',
  'editpin',
  'delpin',
  'repin',
  'pinned',
  'list',
  'graphic',
  'trend',
]);

// ============================================================
// HELPERS
// ============================================================

async function isGroupAdminOrOwner(params: {
  chatId: string | number;
  userId?: number;
  username?: string;
  senderChatId?: number | string;
}): Promise<boolean> {
  if (
    params.userId === 1087968824 &&
    params.senderChatId !== undefined &&
    String(params.senderChatId) === String(params.chatId)
  ) {
    return true;
  }
  if (!params.userId) return false;
  if (await isBotOwner(params.userId, params.username).catch(() => false)) return true;
  const plat = await isAuthorizedTelegramAdmin(String(params.userId), params.username).catch(() => ({
    authorized: false,
  }));
  if (plat.authorized) return true;
  const tg = await isTelegramChatAdministrator(params.chatId, params.userId).catch(() => ({
    isAdmin: false,
  }));
  return tg.isAdmin;
}

function buildMessageUrl(chatId: string, username: string | undefined, messageId: number): string {
  if (username) {
    return `https://t.me/${username}/${messageId}`;
  }
  const cleanId = chatId.startsWith('-100') ? chatId.slice(4) : chatId.replace(/^-/, '');
  return `https://t.me/c/${cleanId}/${messageId}`;
}

function formatUserLabel(u?: {
  first_name?: string;
  last_name?: string;
  username?: string;
  id?: number | string;
}): string {
  if (!u) return 'Member';
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
  return name || (u.username ? `@${u.username}` : `User ${u.id || ''}`);
}

function extractMsgSnippet(msg?: { text?: string; caption?: string }): string {
  const raw = (msg?.text || msg?.caption || '').trim();
  if (!raw) return '(Media / no text)';
  return raw.length > 260 ? `${raw.slice(0, 257)}…` : raw;
}

async function getBotStartUrl(): Promise<string | null> {
  const info = await getVerifiedBotInfo().catch(() => null);
  return info?.username ? `https://t.me/${info.username}?start=help` : null;
}

async function sendDmWithFallback(params: {
  groupChatId: number | string;
  groupReplyToId?: number;
  userId: number;
  dmText: string;
  dmReplyMarkup?: { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> };
  groupSuccessNotice: string;
}): Promise<{ ok: boolean; dmBlocked?: boolean; error?: string }> {
  const dm = await sendTelegramMessage({
    chatId: params.userId,
    text: params.dmText,
    parseMode: 'HTML',
    replyMarkup: params.dmReplyMarkup,
  });

  if (dm.ok) {
    const notice = await sendTelegramMessage({
      chatId: params.groupChatId,
      replyToMessageId: params.groupReplyToId,
      parseMode: 'HTML',
      text: params.groupSuccessNotice,
    }).catch(() => null);
    if (notice && notice.ok && notice.messageId) {
      const mid = notice.messageId;
      setTimeout(() => {
        deleteTelegramMessage({ chatId: params.groupChatId, messageId: mid }).catch(() => {});
      }, 10_000);
    }
    return { ok: true };
  }

  const startUrl = await getBotStartUrl();
  await sendTelegramMessage({
    chatId: params.groupChatId,
    replyToMessageId: params.groupReplyToId,
    parseMode: 'HTML',
    text: '📩 <b>Please start me in private chat first</b> so I can send this information to your DM.',
    replyMarkup: startUrl
      ? { inline_keyboard: [[{ text: '💬 Open Private Chat', url: startUrl }]] }
      : undefined,
  }).catch(() => {});
  return { ok: false, dmBlocked: true, error: dm.error };
}

async function readSetting<T>(key: string, fallback: T): Promise<T> {
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.settingKey, key))
    .limit(1);
  if (!row || row.settingValue === undefined || row.settingValue === null) return fallback;
  return row.settingValue as T;
}

async function writeSetting(key: string, value: unknown): Promise<void> {
  if (value === null || value === undefined) {
    await db.delete(systemSettings).where(eq(systemSettings.settingKey, key));
    return;
  }
  const now = new Date();
  await db
    .insert(systemSettings)
    .values({ settingKey: key, settingValue: value, updatedAt: now })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: { settingValue: value, updatedAt: now },
    });
}

async function resolveTargetUser(params: {
  message: TelegramMessage;
  args: string[];
}): Promise<{ userId: string; firstName: string; lastName: string | null; username: string | null } | null> {
  const replied = params.message.reply_to_message?.from;
  if (replied?.id) {
    return {
      userId: String(replied.id),
      firstName: replied.first_name || replied.username || 'Member',
      lastName: replied.last_name || null,
      username: replied.username || null,
    };
  }
  for (const raw of params.args) {
    const tok = raw.trim();
    if (!tok) continue;
    if (/^\d{5,16}$/.test(tok)) {
      const [row] = await db
        .select({
          id: tgUserProfiles.telegramUserId,
          fn: tgUserProfiles.firstName,
          un: tgUserProfiles.username,
        })
        .from(tgUserProfiles)
        .where(eq(tgUserProfiles.telegramUserId, tok))
        .limit(1);
      return {
        userId: tok,
        firstName: row?.fn || row?.un || `User ${tok}`,
        lastName: null,
        username: row?.un || null,
      };
    }
    if (tok.startsWith('@') && tok.length >= 3) {
      const uname = tok.slice(1).toLowerCase();
      const [row] = await db
        .select({
          id: tgUserProfiles.telegramUserId,
          fn: tgUserProfiles.firstName,
          un: tgUserProfiles.username,
        })
        .from(tgUserProfiles)
        .where(sql`LOWER(${tgUserProfiles.username}) = ${uname}`)
        .limit(1);
      if (row) {
        return {
          userId: row.id,
          firstName: row.fn || `@${row.un || uname}`,
          lastName: null,
          username: row.un || uname,
        };
      }
    }
  }
  return null;
}

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function generateMemberTrendPng(params: {
  groupTitle: string;
  labels: string[];
  cumulativeMembers: number[];
  dailyActive: number[];
  totalLiveMembers: number;
  totalMessages: number;
}): Promise<Buffer> {
  const width = 960;
  const height = 520;
  const padL = 72;
  const padR = 44;
  const padT = 112;
  const padB = 72;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;

  const maxMem = Math.max(10, ...params.cumulativeMembers);
  const maxAct = Math.max(5, ...params.dailyActive);
  const count = Math.max(2, params.labels.length);

  const xAt = (i: number) => padL + (i / (count - 1)) * chartW;
  const yMem = (v: number) => padT + chartH - (v / maxMem) * chartH;

  const linePts = params.cumulativeMembers.map((v, i) => `${xAt(i).toFixed(1)},${yMem(v).toFixed(1)}`).join(' ');
  const areaPath =
    `M ${xAt(0).toFixed(1)},${(padT + chartH).toFixed(1)} ` +
    params.cumulativeMembers.map((v, i) => `L ${xAt(i).toFixed(1)},${yMem(v).toFixed(1)}`).join(' ') +
    ` L ${xAt(count - 1).toFixed(1)},${(padT + chartH).toFixed(1)} Z`;

  const gridLines = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const y = padT + chartH * (1 - f);
      const val = Math.round(maxMem * f);
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="#1e293b" stroke-dasharray="4,4"/>` +
        `<text x="${padL - 12}" y="${(y + 5).toFixed(1)}" fill="#94a3b8" font-size="13" text-anchor="end" font-family="DejaVu Sans, sans-serif">${val}</text>`;
    })
    .join('');

  const barW = Math.max(8, Math.min(28, chartW / (count * 2.1)));
  const bars = params.dailyActive
    .map((v, i) => {
      const bh = Math.max(2, (v / maxAct) * (chartH * 0.42));
      const bx = xAt(i) - barW / 2;
      const by = padT + chartH - bh;
      return `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="#10b981" fill-opacity="0.32"/>`;
    })
    .join('');

  const xLabels = params.labels
    .map((lbl, i) => {
      if (count > 10 && i % 2 !== 0 && i !== count - 1) return '';
      return `<text x="${xAt(i).toFixed(1)}" y="${height - 32}" fill="#94a3b8" font-size="12" text-anchor="middle" font-family="DejaVu Sans, sans-serif">${escapeXml(lbl)}</text>`;
    })
    .join('');

  const dots = params.cumulativeMembers
    .map((v, i) => `<circle cx="${xAt(i).toFixed(1)}" cy="${yMem(v).toFixed(1)}" r="4.5" fill="#38bdf8" stroke="#050a18" stroke-width="2"/>`)
    .join('');

  const titleSafe = escapeXml(params.groupTitle.slice(0, 40));
  const svg = `
<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#050a18"/>
      <stop offset="100%" stop-color="#0d162e"/>
    </linearGradient>
    <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.38"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.02"/>
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg)"/>
  <rect x="18" y="18" width="${width - 36}" height="${height - 36}" rx="18" fill="#091126" stroke="#1e293b" stroke-width="1.5"/>
  <text x="48" y="60" fill="#f8fafc" font-size="24" font-weight="bold" font-family="DejaVu Sans, sans-serif">${titleSafe}</text>
  <text x="48" y="85" fill="#38bdf8" font-size="14" font-family="DejaVu Sans, sans-serif">14-Day Observed Member Trend  •  Live Members: ${params.totalLiveMembers.toLocaleString('en-US')}  •  Tracked Msgs: ${params.totalMessages.toLocaleString('en-US')}</text>
  <rect x="${width - 255}" y="44" width="12" height="12" rx="3" fill="#38bdf8"/>
  <text x="${width - 236}" y="55" fill="#cbd5e1" font-size="12" font-family="DejaVu Sans, sans-serif">Members</text>
  <rect x="${width - 155}" y="44" width="12" height="12" rx="3" fill="#10b981" fill-opacity="0.65"/>
  <text x="${width - 136}" y="55" fill="#cbd5e1" font-size="12" font-family="DejaVu Sans, sans-serif">Daily Active</text>
  ${gridLines}
  ${bars}
  <path d="${areaPath}" fill="url(#areaGrad)"/>
  <polyline fill="none" stroke="#38bdf8" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" points="${linePts}"/>
  ${dots}
  ${xLabels}
</svg>`.trim();

  return await sharp(Buffer.from(svg)).png().toBuffer();
}

// ============================================================
// PENDING INACTIVE ACTION STORE
// ============================================================

interface PendingInactiveBatch {
  id: string;
  chatId: string;
  groupId: number;
  adminId: string;
  days: number;
  userIds: string[];
  createdAt: number;
}

// ============================================================
// MAIN COMMAND HANDLER
// ============================================================

export async function handleExpertSuiteCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command: string; replyMessageId?: number }> {
  const cmd = params.command.toLowerCase();
  const chat = params.message.chat;
  const from = params.message.from;
  if (!from?.id) return { handled: false, failed: false, reason: 'no_sender', command: cmd };

  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const chatIdStr = String(chat.id);
  const replyToId = params.message.message_id;

  const sendCard = async (
    text: string,
    replyMarkup?: { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> },
    reason = `exp_ok:${cmd}`
  ) => {
    const sent = await sendTelegramMessage({
      chatId: chat.id,
      text,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      reason: sent.ok ? reason : `send_failed:${reason}:${sent.error || 'unknown'}`,
      command: cmd,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  try {
    // ── /delwarn (Admin: delete replied message + add warn) ───
    if (cmd === 'delwarn') {
      if (!isGroup) return await sendCard('⚠️ Use <code>/delwarn [reason]</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Group Admins Only!</b>');

      const replied = params.message.reply_to_message;
      if (!replied || !replied.from?.id) {
        return await sendCard('⚠️ Reply to a user’s message with <code>/delwarn [reason]</code>.');
      }

      const targetId = replied.from.id;
      const targetProtected = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: targetId,
        username: replied.from.username,
      });
      if (targetProtected) {
        return await sendCard('🛡️ Cannot warn a protected administrator or owner.');
      }

      const group = await params.ensureGroupRegistered(chatIdStr);
      if (!group) return await sendCard('⚠️ Group is not registered yet.');

      const reason = params.rawArgsText.trim() || 'Group rule violation (delwarn)';
      if (replied.message_id) {
        await deleteTelegramMessage({ chatId: chat.id, messageId: replied.message_id }).catch(() => {});
      }

      const targetName = formatUserLabel(replied.from);
      await db.insert(groupWarnings).values({
        groupId: group.id,
        telegramChatId: chatIdStr,
        targetTelegramUserId: String(targetId),
        targetName,
        reason,
        issuedByTelegramUserId: String(from.id),
        issuedByName: formatUserLabel(from),
        isActive: true,
      });

      const [{ cnt }] = await db
        .select({ cnt: sql<number>`count(*)::int` })
        .from(groupWarnings)
        .where(
          and(
            eq(groupWarnings.groupId, group.id),
            eq(groupWarnings.targetTelegramUserId, String(targetId)),
            eq(groupWarnings.isActive, true)
          )
        );
      const secCfg = await getOrCreateSecurityProConfig(group.id, chatIdStr).catch(() => null);
      const threshold = secCfg?.warnThreshold || 3;
      const totalWarns = Number(cnt || 1);

      let autoActionNote = '';
      if (totalWarns >= threshold && secCfg) {
        if (secCfg.warnAction === 'ban') {
          await banTelegramChatMember({ chatId: chat.id, userId: targetId }).catch(() => {});
          autoActionNote = `\n🔨 Reached ${totalWarns}/${threshold} warns — user <b>BANNED</b>.`;
        } else if (secCfg.warnAction === 'kick') {
          await banTelegramChatMember({
            chatId: chat.id,
            userId: targetId,
            untilDateUnix: Math.floor(Date.now() / 1000) + 60,
          }).catch(() => {});
          autoActionNote = `\n👢 Reached ${totalWarns}/${threshold} warns — user <b>KICKED</b>.`;
        } else if (secCfg.warnAction === 'mute') {
          const mins = secCfg.warnMuteMinutes || 60;
          await restrictTelegramChatMember({
            chatId: chat.id,
            userId: targetId,
            untilDateUnix: Math.floor(Date.now() / 1000) + mins * 60,
            permissions: { can_send_messages: false },
          }).catch(() => {});
          autoActionNote = `\n🔇 Reached ${totalWarns}/${threshold} warns — user <b>MUTED (${mins}m)</b>.`;
        }
      }

      await logModerationAction({
        groupId: group.id,
        telegramChatId: chatIdStr,
        action: 'delwarn',
        targetTelegramId: targetId,
        targetName,
        actorTelegramId: from.id,
        actorName: formatUserLabel(from),
        reason,
        telegramMessageId: replied.message_id,
      }).catch(() => {});

      const notice = await sendTelegramMessage({
        chatId: chat.id,
        parseMode: 'HTML',
        text:
          `⚠️ <b>Deleted &amp; Warned!</b>\n` +
          `👤 <b>User:</b> <a href="tg://user?id=${targetId}">${escapeHtml(targetName)}</a>\n` +
          `📊 <b>Warns:</b> <b>${totalWarns}/${threshold}</b>\n` +
          `📝 <b>Reason:</b> ${escapeHtml(reason)}${autoActionNote}`,
      });
      await deleteTelegramMessage({ chatId: chat.id, messageId: replyToId }).catch(() => {});
      return {
        handled: notice.ok,
        failed: !notice.ok,
        reason: 'delwarn_done',
        command: cmd,
        replyMessageId: notice.ok ? notice.messageId : undefined,
      };
    }

    // ── /logdel (Admin/Mod/Cleaner: delete + send to Log Channel) ──
    if (cmd === 'logdel') {
      if (!isGroup) return await sendCard('🛃 Use <code>/logdel [reason]</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Admins &amp; Cleaners Only!</b>');

      const replied = params.message.reply_to_message;
      if (!replied?.message_id) {
        return await sendCard('🛃 Reply to a message with <code>/logdel [reason]</code>.');
      }

      const group = await params.ensureGroupRegistered(chatIdStr);
      const reason = params.rawArgsText.trim() || 'Removed via /logdel';
      const snippet = extractMsgSnippet(replied);

      await deleteTelegramMessage({ chatId: chat.id, messageId: replied.message_id }).catch(() => {});
      await deleteTelegramMessage({ chatId: chat.id, messageId: replyToId }).catch(() => {});

      const [logCfg] = await db
        .select()
        .from(groupLogConfig)
        .where(eq(groupLogConfig.telegramChatId, chatIdStr))
        .limit(1);

      let loggedToChannel = false;
      if (logCfg?.isEnabled && logCfg.logChatId) {
        const logRes = await sendTelegramMessage({
          chatId: logCfg.logChatId,
          parseMode: 'HTML',
          text: formatBotCard({
            theme: 'moderation',
            title: '🛃 /logdel — Message Removed',
            statusBadge: 'LOGGED',
            lines: [
              `🏠 <b>Group:</b> ${escapeHtml(group?.title || chat.title || chatIdStr)}`,
              `👤 <b>Author:</b> ${escapeHtml(formatUserLabel(replied.from))} (<code>${replied.from?.id || 'n/a'}</code>)`,
              `👮 <b>Deleted By:</b> ${escapeHtml(formatUserLabel(from))}`,
              `📝 <b>Reason:</b> ${escapeHtml(reason)}`,
              `💬 <b>Content:</b> <i>${escapeHtml(snippet)}</i>`,
            ],
          }),
        }).catch(() => ({ ok: false }));
        loggedToChannel = Boolean(logRes.ok);
      }

      if (group) {
        await logModerationAction({
          groupId: group.id,
          telegramChatId: chatIdStr,
          action: 'logdel',
          targetTelegramId: replied.from?.id,
          targetName: formatUserLabel(replied.from),
          actorTelegramId: from.id,
          actorName: formatUserLabel(from),
          reason: `${reason} | ${snippet.slice(0, 120)}`,
          telegramMessageId: replied.message_id,
        }).catch(() => {});
      }

      const notice = await sendTelegramMessage({
        chatId: chat.id,
        parseMode: 'HTML',
        text: loggedToChannel
          ? '🛃 Message deleted and sent to the Log Channel.'
          : '🛃 Message deleted &amp; saved to audit log. <i>(Tip: set a Log Channel with /setlog to forward copies.)</i>',
      }).catch(() => null);
      if (notice && notice.ok && notice.messageId) {
        const mid = notice.messageId;
        setTimeout(() => {
          deleteTelegramMessage({ chatId: chat.id, messageId: mid }).catch(() => {});
        }, 6000);
      }
      return { handled: true, failed: false, reason: 'logdel_done', command: cmd };
    }

    // ── /me (Private DM: own info, group info, warns, rules, banned words) ──
    if (cmd === 'me') {
      if (!isGroup) return await sendCard('◽️ Use <code>/me</code> inside a group to receive your full group card in DM.');
      const group = await params.ensureGroupRegistered(chatIdStr);
      if (!group) return await sendCard('⚠️ Group is not registered yet.');

      const [settingsRows, secRows, warnRows, statRows, profileRows] = await Promise.all([
        db.select().from(groupSettings).where(eq(groupSettings.groupId, group.id)).limit(1),
        db.select().from(tgGroupSecurityConfig).where(eq(tgGroupSecurityConfig.chatId, chatIdStr)).limit(1),
        db
          .select({ reason: groupWarnings.reason, createdAt: groupWarnings.createdAt })
          .from(groupWarnings)
          .where(
            and(
              eq(groupWarnings.groupId, group.id),
              eq(groupWarnings.targetTelegramUserId, String(from.id)),
              eq(groupWarnings.isActive, true)
            )
          )
          .orderBy(desc(groupWarnings.createdAt))
          .limit(10),
        db
          .select()
          .from(groupUserStats)
          .where(and(eq(groupUserStats.groupId, group.id), eq(groupUserStats.telegramUserId, String(from.id))))
          .limit(1),
        db
          .select()
          .from(tgUserProfiles)
          .where(eq(tgUserProfiles.telegramUserId, String(from.id)))
          .limit(1),
      ]);

      const settings = settingsRows[0];
      const sec = secRows[0];
      const st = statRows[0];
      const prof = profileRows[0];
      const bannedWords = (sec?.blacklistWordsJson || []).slice(0, 25);
      const rules = settings?.rulesText?.trim() || 'No custom rules configured yet.';

      const dmText = formatBotCard({
        theme: 'ranking',
        title: `◽️ My Info — ${escapeHtml(group.title)}`,
        statusBadge: `LV.${prof?.level || 1}`,
        lines: [
          `<b>👤 Your Profile</b>`,
          `• Name: <b>${escapeHtml(formatUserLabel(from))}</b>`,
          `• User ID: <code>${from.id}</code>`,
          from.username ? `• Username: @${escapeHtml(from.username)}` : `• Username: None`,
          `• Group Messages: <b>${Number(st?.messagesCount || 0)}</b> · Points: <b>${Number(st?.rankingPoints || 0)}</b>`,
          `• Global Coins: <b>${Number(prof?.coins || 0).toLocaleString('en-US')}</b>`,
          '',
          `<b>🏠 Group Info</b>`,
          `• Title: <b>${escapeHtml(group.title)}</b>`,
          `• Chat ID: <code>${chatIdStr}</code>`,
          '',
          `<b>⚠️ Your Active Warns (${warnRows.length})</b>`,
          ...(warnRows.length > 0
            ? warnRows.map((w, i) => `${i + 1}. ${escapeHtml(w.reason)}`)
            : ['✅ Clean record — 0 warnings!']),
          '',
          `<b>📜 Group Rules</b>`,
          escapeHtml(rules.slice(0, 700)),
          '',
          `<b>🚫 Banned Words (${bannedWords.length})</b>`,
          bannedWords.length > 0
            ? bannedWords.map((w) => `<code>${escapeHtml(w)}</code>`).join(', ')
            : 'None configured.',
        ],
      });

      const dmRes = await sendDmWithFallback({
        groupChatId: chat.id,
        groupReplyToId: replyToId,
        userId: from.id,
        dmText,
        groupSuccessNotice: `📩 <b>${escapeHtml(formatUserLabel(from))}</b>, I sent your personal info, warns, rules &amp; banned words to your private chat!`,
      });
      return { handled: true, failed: !dmRes.ok && !dmRes.dmBlocked, reason: 'me_sent_dm', command: cmd };
    }

    // ── /send <HTML message> (Admin posts as Bot) ─────────────
    if (cmd === 'send') {
      if (!isGroup) return await sendCard('🕵🏻 Use <code>/send Hello World!</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Group Admins Only!</b>');

      const body = params.rawArgsText.trim();
      if (!body) {
        return await sendCard('🕵🏻 <b>Usage:</b> <code>/send Hello &lt;b&gt;World&lt;/b&gt;!</code>');
      }

      const sent = await sendTelegramMessage({
        chatId: chat.id,
        text: body,
        parseMode: 'HTML',
        replyToMessageId: params.message.reply_to_message?.message_id,
      });
      if (sent.ok) {
        await deleteTelegramMessage({ chatId: chat.id, messageId: replyToId }).catch(() => {});
        return { handled: true, failed: false, reason: 'send_html_ok', command: cmd, replyMessageId: sent.messageId };
      }
      return await sendCard(`⚠️ Failed to send HTML message: <code>${escapeHtml(sent.error || 'Invalid HTML')}</code>`);
    }

    // ── /intervention (Notify Official Bot Support / Owner) ───
    if (cmd === 'intervention') {
      if (!isGroup) return await sendCard('👮🏻 Use <code>/intervention [reason]</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Admins &amp; Moderators Only!</b>');

      const cdKey = `intervention_cd:${chatIdStr}`;
      const lastTs = await readSetting<number>(cdKey, 0);
      if (Date.now() - lastTs < 10 * 60_000) {
        const minsLeft = Math.ceil((10 * 60_000 - (Date.now() - lastTs)) / 60_000);
        return await sendCard(`⏳ Support request already sent recently. Please wait <b>${minsLeft}m</b> before requesting again.`);
      }

      const group = await params.ensureGroupRegistered(chatIdStr);
      const reason = params.rawArgsText.trim() || 'Admin requested official bot support.';
      const invRes = await exportTelegramChatInviteLink({ chatId: chat.id }).catch(() => null);
      const inviteLink = invRes && invRes.ok ? invRes.inviteLink : null;

      const ownerIds = new Set<string>();
      const envOwner = process.env.BOT_OWNER_ID?.trim() || process.env.TELEGRAM_OWNER_ID?.trim();
      if (envOwner) ownerIds.add(envOwner);
      const authIds = await getAllAuthorizedTelegramAdminIds().catch(() => []);
      for (const id of authIds) if (id) ownerIds.add(String(id));

      let notified = 0;
      const alertText = formatBotCard({
        theme: 'moderation',
        title: '🆘 OFFICIAL SUPPORT INTERVENTION',
        statusBadge: 'URGENT',
        lines: [
          `🏠 <b>Group:</b> ${escapeHtml(group?.title || chat.title || chatIdStr)}`,
          `🆔 <b>Chat ID:</b> <code>${chatIdStr}</code>`,
          `👮 <b>Requested By:</b> ${escapeHtml(formatUserLabel(from))} (<code>${from.id}</code>)`,
          `📝 <b>Reason:</b> ${escapeHtml(reason)}`,
          inviteLink ? `🔗 <b>Invite:</b> ${escapeHtml(inviteLink)}` : '🔗 <b>Invite:</b> Unavailable (bot lacks invite link right)',
        ],
      });

      for (const oid of ownerIds) {
        const r = await sendTelegramMessage({
          chatId: oid,
          text: alertText,
          parseMode: 'HTML',
        }).catch(() => ({ ok: false }));
        if (r.ok) notified++;
      }

      await writeSetting(cdKey, Date.now());
      return await sendCard(
        formatBotCard({
          theme: 'moderation',
          title: '🆘 Support Intervention Requested',
          statusBadge: notified > 0 ? 'SENT' : 'LOGGED',
          lines: [
            notified > 0
              ? `✅ Official Bot Support (${notified} owner alert${notified > 1 ? 's' : ''}) has been notified with your group details.`
              : '✅ Request recorded in system audit logs.',
            `<i>Reason:</i> ${escapeHtml(reason)}`,
          ],
        })
      );
    }

    // ── /infopvt (Admin/Mod: user info sent in DM) ────────────
    if (cmd === 'infopvt') {
      if (!isGroup) return await sendCard('👮🏻 Use <code>/infopvt</code> inside a group (reply / @user / ID).');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Admins &amp; Moderators Only!</b>');

      const target = await resolveTargetUser({ message: params.message, args: params.args });
      if (!target) {
        return await sendCard('👮🏻 Reply to a user or provide <code>@username</code> / ID: <code>/infopvt @user</code>');
      }

      const group = await params.ensureGroupRegistered(chatIdStr);
      const [tgMem, [prof], [st], warnCntRows] = await Promise.all([
        getTelegramChatMember(chat.id, Number(target.userId)).catch(() => null),
        db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, target.userId)).limit(1),
        group
          ? db
              .select()
              .from(groupUserStats)
              .where(and(eq(groupUserStats.groupId, group.id), eq(groupUserStats.telegramUserId, target.userId)))
              .limit(1)
          : Promise.resolve([]),
        group
          ? db
              .select({ cnt: sql<number>`count(*)::int` })
              .from(groupWarnings)
              .where(
                and(
                  eq(groupWarnings.groupId, group.id),
                  eq(groupWarnings.targetTelegramUserId, target.userId),
                  eq(groupWarnings.isActive, true)
                )
              )
          : Promise.resolve([{ cnt: 0 }]),
      ]);

      const status = tgMem && tgMem.ok ? tgMem.member.status : 'unknown';
      const dmText = formatBotCard({
        theme: 'ranking',
        title: `👮🏻 Private User Info — ${escapeHtml(target.firstName)}`,
        statusBadge: status.toUpperCase(),
        lines: [
          `🏠 <b>Group:</b> ${escapeHtml(group?.title || chat.title || chatIdStr)}`,
          `🆔 <b>User ID:</b> <code>${target.userId}</code>`,
          `👤 <b>Name:</b> ${escapeHtml([target.firstName, target.lastName].filter(Boolean).join(' '))}`,
          target.username ? `🔗 <b>Username:</b> @${escapeHtml(target.username)}` : `🔗 <b>Username:</b> None`,
          `💬 <b>Group Messages:</b> <b>${Number(st?.messagesCount || 0)}</b>`,
          `🏆 <b>Group Points:</b> <b>${Number(st?.rankingPoints || 0)}</b>`,
          `⚠️ <b>Active Warns:</b> <b>${Number(warnCntRows[0]?.cnt || 0)}</b>`,
          `🪙 <b>Coins:</b> <b>${Number(prof?.coins || 0).toLocaleString('en-US')}</b> · Lv.${prof?.level || 1}`,
        ],
      });

      const dmRes = await sendDmWithFallback({
        groupChatId: chat.id,
        groupReplyToId: replyToId,
        userId: from.id,
        dmText,
        groupSuccessNotice: `📩 Sent <b>${escapeHtml(target.firstName)}</b>’s info privately to your DM.`,
      });
      return { handled: true, failed: !dmRes.ok && !dmRes.dmBlocked, reason: 'infopvt_sent', command: cmd };
    }

    // ── /geturl (All users: direct link to replied message) ───
    if (cmd === 'geturl') {
      if (!isGroup) return await sendCard('👥 Use <code>/geturl</code> inside a group by replying to a message.');
      const replied = params.message.reply_to_message;
      if (!replied?.message_id) {
        return await sendCard('👥 Reply to any message with <code>/geturl</code> to get its direct link.');
      }
      const chatInfo = await getTelegramChatInfo(chat.id).catch(() => null);
      const uname = chatInfo && chatInfo.ok ? chatInfo.chat.username : chat.username;
      const url = buildMessageUrl(chatIdStr, uname, replied.message_id);
      return await sendCard(
        `🔗 <b>Direct Message Link:</b>\n${escapeHtml(url)}`,
        { inline_keyboard: [[{ text: '↗️ Jump to Message', url }]] }
      );
    }

    // ── /inactives [days] (Admin: inactive list in DM w/ punish) ──
    if (cmd === 'inactives') {
      if (!isGroup) return await sendCard('🕵🏻 Use <code>/inactives [days]</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Group Admins Only!</b>');

      const group = await params.ensureGroupRegistered(chatIdStr);
      if (!group) return await sendCard('⚠️ Group is not registered yet.');

      const days = Math.max(1, Math.min(365, Number.parseInt(params.args[0] || '7', 10) || 7));
      const cutoff = new Date(Date.now() - days * 86_400_000);

      const rows = await db
        .select({
          userId: groupMembers.telegramUserId,
          firstName: groupMembers.firstName,
          username: groupMembers.username,
          messageCount: groupMembers.messageCount,
          lastSeenAt: groupMembers.lastSeenAt,
        })
        .from(groupMembers)
        .where(
          and(
            eq(groupMembers.groupId, group.id),
            eq(groupMembers.isBot, false),
            eq(groupMembers.isAdmin, false),
            lt(groupMembers.lastSeenAt, cutoff)
          )
        )
        .orderBy(groupMembers.lastSeenAt)
        .limit(30);

      if (rows.length === 0) {
        return await sendCard(`✅ No tracked non-admin members inactive for <b>${days}+ days</b> in <b>${escapeHtml(group.title)}</b>.`);
      }

      const bid = crypto.randomBytes(4).toString('hex');
      const batch: PendingInactiveBatch = {
        id: bid,
        chatId: chatIdStr,
        groupId: group.id,
        adminId: String(from.id),
        days,
        userIds: rows.map((r) => r.userId),
        createdAt: Date.now(),
      };
      await writeSetting(`inact_batch:${bid}`, batch);

      const lines = rows.map((r, i) => {
        const agoDays = Math.floor((Date.now() - new Date(r.lastSeenAt).getTime()) / 86_400_000);
        const tag = r.username ? `@${escapeHtml(r.username)}` : `<code>${r.userId}</code>`;
        return `${i + 1}. <b>${escapeHtml(r.firstName)}</b> (${tag}) — ${agoDays}d ago · ${r.messageCount} msgs`;
      });

      const dmText = formatBotCard({
        theme: 'moderation',
        title: `🕵🏻 Inactive Members (${days}+ days)`,
        statusBadge: `${rows.length} FOUND`,
        lines: [
          `🏠 <b>Group:</b> ${escapeHtml(group.title)}`,
          '',
          ...lines,
          '',
          '<i>Choose an action below (admins &amp; bots are always skipped):</i>',
        ],
      });

      const dmRes = await sendDmWithFallback({
        groupChatId: chat.id,
        groupReplyToId: replyToId,
        userId: from.id,
        dmText,
        dmReplyMarkup: {
          inline_keyboard: [
            [
              { text: `👢 Kick All (${rows.length})`, callback_data: `exp:inact:kick:${bid}` },
              { text: `🔇 Mute 7d (${rows.length})`, callback_data: `exp:inact:mute:${bid}` },
            ],
            [{ text: '❌ Cancel', callback_data: `exp:inact:cancel:${bid}` }],
          ],
        },
        groupSuccessNotice: `📩 Sent <b>${rows.length}</b> inactive member(s) (${days}+ days) to your private chat.`,
      });
      return { handled: true, failed: !dmRes.ok && !dmRes.dmBlocked, reason: 'inactives_sent', command: cmd };
    }

    // ── /pin [message] (Bot sends & pins when text args given; fallback for reply /pin) ──
    if (cmd === 'pin') {
      const raw = params.rawArgsText.trim();
      const lower = raw.toLowerCase();
      // Let existing reply-based /pin or /pin silent pass through cleanly
      if (!raw || ['silent', 'quiet', 'nomention'].includes(lower)) {
        return { handled: false, failed: false, reason: 'pin_reply_passthrough', command: cmd };
      }
      if (!isGroup) return await sendCard('🕵🏻 Use <code>/pin [message]</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Group Admins Only!</b>');

      const sent = await sendTelegramMessage({
        chatId: chat.id,
        text: raw,
        parseMode: 'HTML',
      });
      if (!sent.ok) {
        return await sendCard(`⚠️ Failed to send message to pin: <code>${escapeHtml(sent.error || 'error')}</code>`);
      }
      const pinRes = await pinTelegramChatMessage(chat.id, sent.messageId, false);
      if (!pinRes.ok) {
        return await sendCard(
          `⚠️ Message sent (#${sent.messageId}) but pin failed: <code>${escapeHtml(pinRes.error)}</code>\n<i>Ensure the bot has Pin Messages right.</i>`
        );
      }
      await deleteTelegramMessage({ chatId: chat.id, messageId: replyToId }).catch(() => {});
      return { handled: true, failed: false, reason: 'pin_sent_and_pinned', command: cmd, replyMessageId: sent.messageId };
    }

    // ── /editpin [message] (Edit current pinned msg if from Bot) ──
    if (cmd === 'editpin') {
      if (!isGroup) return await sendCard('🕵🏻 Use <code>/editpin [new message]</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Group Admins Only!</b>');

      const newText = params.rawArgsText.trim();
      if (!newText) return await sendCard('🕵🏻 <b>Usage:</b> <code>/editpin New pinned message text</code>');

      const [chatInfo, botInfo] = await Promise.all([
        getTelegramChatInfo(chat.id).catch(() => null),
        getVerifiedBotInfo().catch(() => null),
      ]);
      const pinned = chatInfo && chatInfo.ok ? chatInfo.chat.pinned_message : undefined;
      if (!pinned?.message_id) {
        return await sendCard('📌 There is no pinned message in this group right now.');
      }
      if (botInfo && pinned.from?.id && pinned.from.id !== botInfo.id) {
        return await sendCard('⚠️ Telegram only allows editing pinned messages that were sent by <b>this bot</b>.');
      }

      const editOk = await editTelegramMessageText({
        chatId: chat.id,
        messageId: pinned.message_id,
        text: newText,
        parseMode: 'HTML',
      });
      if (!editOk) {
        return await sendCard('⚠️ Failed to edit pinned message. <i>Ensure it is a text message sent by this bot and the HTML is valid.</i>');
      }
      await deleteTelegramMessage({ chatId: chat.id, messageId: replyToId }).catch(() => {});
      return { handled: true, failed: false, reason: 'editpin_ok', command: cmd };
    }

    // ── /delpin (Unpin current pinned message) ────────────────
    if (cmd === 'delpin') {
      if (!isGroup) return await sendCard('🕵🏻 Use <code>/delpin</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Group Admins Only!</b>');

      const chatInfo = await getTelegramChatInfo(chat.id).catch(() => null);
      const pinnedId = chatInfo && chatInfo.ok ? chatInfo.chat.pinned_message?.message_id : undefined;
      const res = await unpinTelegramChatMessage(chat.id, pinnedId);
      return await sendCard(
        res.ok
          ? '📌 <b>Pinned message removed!</b>'
          : `⚠️ Unpin failed: <code>${escapeHtml(res.error)}</code>`
      );
    }

    // ── /repin (Unpin & re-pin current pinned msg w/ notify) ──
    if (cmd === 'repin') {
      if (!isGroup) return await sendCard('🕵🏻 Use <code>/repin</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Group Admins Only!</b>');

      const chatInfo = await getTelegramChatInfo(chat.id).catch(() => null);
      const pinnedId = chatInfo && chatInfo.ok ? chatInfo.chat.pinned_message?.message_id : undefined;
      if (!pinnedId) {
        return await sendCard('📌 No pinned message found to re-pin.');
      }
      await unpinTelegramChatMessage(chat.id, pinnedId).catch(() => {});
      const pinRes = await pinTelegramChatMessage(chat.id, pinnedId, false);
      return await sendCard(
        pinRes.ok
          ? '📌 <b>Pinned message re-pinned with notification!</b>'
          : `⚠️ Re-pin failed: <code>${escapeHtml(pinRes.error)}</code>`
      );
    }

    // ── /pinned (All users: refer to current pinned message) ──
    if (cmd === 'pinned') {
      if (!isGroup) return await sendCard('👥 Use <code>/pinned</code> inside a group.');
      const chatInfo = await getTelegramChatInfo(chat.id).catch(() => null);
      const pinned = chatInfo && chatInfo.ok ? chatInfo.chat.pinned_message : undefined;
      if (!pinned?.message_id) {
        return await sendCard('📌 There is no pinned message in this group right now.');
      }
      const url = buildMessageUrl(chatIdStr, chatInfo && chatInfo.ok ? chatInfo.chat.username : chat.username, pinned.message_id);
      const snippet = extractMsgSnippet(pinned);
      const sent = await sendTelegramMessage({
        chatId: chat.id,
        replyToMessageId: pinned.message_id,
        parseMode: 'HTML',
        text: `📌 <b>Current Pinned Message</b>\n<i>${escapeHtml(snippet)}</i>`,
        replyMarkup: { inline_keyboard: [[{ text: '↗️ Open Pinned', url }]] },
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        reason: 'pinned_ref_ok',
        command: cmd,
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    // ── /list & /list roles (Group Admin DM; DM keeps whisper /list) ──
    if (cmd === 'list') {
      if (!isGroup) {
        return { handled: false, failed: false, reason: 'list_whisper_passthrough', command: cmd };
      }
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) {
        return { handled: false, failed: false, reason: 'list_non_admin_passthrough', command: cmd };
      }

      const group = await params.ensureGroupRegistered(chatIdStr);
      if (!group) return await sendCard('⚠️ Group is not registered yet.');
      const sub = (params.args[0] || '').toLowerCase();

      if (sub === 'roles' || sub === 'role') {
        const [adminsRes, approvals] = await Promise.all([
          getTelegramChatAdministrators(chat.id).catch(() => null),
          db
            .select({
              userId: groupApprovals.telegramUserId,
              firstName: groupApprovals.firstName,
              username: groupApprovals.username,
            })
            .from(groupApprovals)
            .where(and(eq(groupApprovals.groupId, group.id), eq(groupApprovals.isApproved, true)))
            .limit(40),
        ]);

        const creators: string[] = [];
        const admins: string[] = [];
        if (adminsRes && adminsRes.ok) {
          for (const a of adminsRes.admins) {
            const customTitle = (a as { custom_title?: string }).custom_title;
            const label = `${escapeHtml(a.user.first_name || a.user.username || 'Admin')}${a.user.username ? ` (@${escapeHtml(a.user.username)})` : ''}${customTitle ? ` — <i>${escapeHtml(customTitle)}</i>` : ''}`;
            if (a.status === 'creator') creators.push(`👑 ${label}`);
            else admins.push(`🛡️ ${label}`);
          }
        }
        const trusted = approvals.map(
          (t) => `✅ ${escapeHtml(t.firstName)}${t.username ? ` (@${escapeHtml(t.username)})` : ''}`
        );

        const dmText = formatBotCard({
          theme: 'moderation',
          title: `🕵🏻 Special Roles — ${escapeHtml(group.title)}`,
          statusBadge: `${creators.length + admins.length + trusted.length} ROLES`,
          lines: [
            `<b>👑 Creator</b>`,
            ...(creators.length ? creators : ['—']),
            '',
            `<b>🛡️ Administrators (${admins.length})</b>`,
            ...(admins.length ? admins : ['—']),
            '',
            `<b>✅ Approved / Trusted (${trusted.length})</b>`,
            ...(trusted.length ? trusted : ['None']),
          ],
        });

        const dmRes = await sendDmWithFallback({
          groupChatId: chat.id,
          groupReplyToId: replyToId,
          userId: from.id,
          dmText,
          groupSuccessNotice: `📩 Sent all special roles of <b>${escapeHtml(group.title)}</b> to your private chat.`,
        });
        return { handled: true, failed: !dmRes.ok && !dmRes.dmBlocked, reason: 'list_roles_dm', command: cmd };
      }

      // /list — member message counts in DM
      const members = await db
        .select({
          userId: groupUserStats.telegramUserId,
          firstName: groupUserStats.firstName,
          username: groupUserStats.username,
          messagesCount: groupUserStats.messagesCount,
        })
        .from(groupUserStats)
        .where(eq(groupUserStats.groupId, group.id))
        .orderBy(desc(groupUserStats.messagesCount))
        .limit(60);

      const lines = members.map((m, i) => {
        const tag = m.username ? `@${escapeHtml(m.username)}` : `<code>${m.userId}</code>`;
        return `${i + 1}. <b>${escapeHtml(m.firstName)}</b> (${tag}) — <b>${Number(m.messagesCount || 0)}</b> msgs`;
      });

      const dmText = formatBotCard({
        theme: 'ranking',
        title: `🕵🏻 Group Users &amp; Messages`,
        statusBadge: `${members.length} TRACKED`,
        lines: [
          `🏠 <b>Group:</b> ${escapeHtml(group.title)}`,
          '',
          ...(lines.length ? lines : ['No tracked messages yet.']),
        ],
      });

      const dmRes = await sendDmWithFallback({
        groupChatId: chat.id,
        groupReplyToId: replyToId,
        userId: from.id,
        dmText,
        groupSuccessNotice: `📩 Sent the list of <b>${members.length}</b> group users &amp; message counts to your private chat.`,
      });
      return { handled: true, failed: !dmRes.ok && !dmRes.dmBlocked, reason: 'list_users_dm', command: cmd };
    }

    // ── /graphic (Admin: real PNG member trend graph) ─────────
    if (cmd === 'graphic') {
      if (!isGroup) return await sendCard('🕵🏻 Use <code>/graphic</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Group Admins Only!</b>');

      const group = await params.ensureGroupRegistered(chatIdStr);
      if (!group) return await sendCard('⚠️ Group is not registered yet.');

      const days = 14;
      const now = new Date();
      const startOfWindow = new Date(now.getTime() - (days - 1) * 86_400_000);
      startOfWindow.setUTCHours(0, 0, 0, 0);

      const [memberRows, liveCntRes, msgSumRows] = await Promise.all([
        db
          .select({ createdAt: groupMembers.createdAt, lastSeenAt: groupMembers.lastSeenAt })
          .from(groupMembers)
          .where(and(eq(groupMembers.groupId, group.id), eq(groupMembers.isBot, false))),
        getTelegramChatMemberCount(chat.id).catch(() => null),
        db
          .select({ total: sql<number>`coalesce(sum(${groupUserStats.messagesCount}), 0)::int` })
          .from(groupUserStats)
          .where(eq(groupUserStats.groupId, group.id)),
      ]);

      const labels: string[] = [];
      const cumulativeMembers: number[] = [];
      const dailyActive: number[] = [];

      for (let i = 0; i < days; i++) {
        const dayStart = new Date(startOfWindow.getTime() + i * 86_400_000);
        const dayEnd = new Date(dayStart.getTime() + 86_400_000);
        labels.push(`${dayStart.getUTCMonth() + 1}/${dayStart.getUTCDate()}`);
        cumulativeMembers.push(memberRows.filter((m) => new Date(m.createdAt) < dayEnd).length);
        dailyActive.push(
          memberRows.filter((m) => {
            const t = new Date(m.lastSeenAt);
            return t >= dayStart && t < dayEnd;
          }).length
        );
      }

      const liveTotal = liveCntRes && liveCntRes.ok ? liveCntRes.count : memberRows.length;
      const totalMsgs = Number(msgSumRows[0]?.total || 0);

      const pngBuffer = await generateMemberTrendPng({
        groupTitle: group.title,
        labels,
        cumulativeMembers,
        dailyActive,
        totalLiveMembers: liveTotal,
        totalMessages: totalMsgs,
      });

      const photoRes = await sendTelegramPhoto({
        chatId: chat.id,
        photoBuffer: pngBuffer,
        filename: `group_trend_${group.id}.png`,
        caption: `📈 <b>${escapeHtml(group.title)} — 14-Day Trend</b>\n👥 Live Members: <b>${liveTotal.toLocaleString('en-US')}</b> · Observed: <b>${memberRows.length}</b> · Tracked Msgs: <b>${totalMsgs.toLocaleString('en-US')}</b>`,
        replyToMessageId: replyToId,
      });

      if (photoRes.ok) {
        return { handled: true, failed: false, reason: 'graphic_sent', command: cmd, replyMessageId: photoRes.messageId };
      }
      return await sendCard(`⚠️ Could not send trend graph: <code>${escapeHtml(photoRes.error)}</code>`);
    }

    // ── /trend (Admin: group growth statistics card) ──────────
    if (cmd === 'trend') {
      if (!isGroup) return await sendCard('🕵🏻 Use <code>/trend</code> inside a group.');
      const isAdmin = await isGroupAdminOrOwner({
        chatId: chat.id,
        userId: from.id,
        username: from.username,
        senderChatId: params.message.sender_chat?.id,
      });
      if (!isAdmin) return await sendCard('🔒 <b>Group Admins Only!</b>');

      const group = await params.ensureGroupRegistered(chatIdStr);
      if (!group) return await sendCard('⚠️ Group is not registered yet.');

      const now = Date.now();
      const d1 = new Date(now - 86_400_000);
      const d7 = new Date(now - 7 * 86_400_000);
      const d14 = new Date(now - 14 * 86_400_000);
      const d30 = new Date(now - 30 * 86_400_000);

      const [liveCntRes, memberRows, msgSumRows, warnRows, evtRows] = await Promise.all([
        getTelegramChatMemberCount(chat.id).catch(() => null),
        db
          .select({ createdAt: groupMembers.createdAt, lastSeenAt: groupMembers.lastSeenAt })
          .from(groupMembers)
          .where(and(eq(groupMembers.groupId, group.id), eq(groupMembers.isBot, false))),
        db
          .select({
            totalMsgs: sql<number>`coalesce(sum(${groupUserStats.messagesCount}), 0)::int`,
            totalPts: sql<number>`coalesce(sum(${groupUserStats.rankingPoints}), 0)::int`,
          })
          .from(groupUserStats)
          .where(eq(groupUserStats.groupId, group.id)),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(groupWarnings)
          .where(and(eq(groupWarnings.groupId, group.id), gte(groupWarnings.createdAt, d7))),
        db
          .select({ cnt: sql<number>`count(*)::int` })
          .from(groupEventLogs)
          .where(and(eq(groupEventLogs.groupId, group.id), gte(groupEventLogs.createdAt, d7))),
      ]);

      const liveTotal = liveCntRes && liveCntRes.ok ? liveCntRes.count : memberRows.length;
      const new7d = memberRows.filter((m) => new Date(m.createdAt) >= d7).length;
      const prev7d = memberRows.filter((m) => {
        const t = new Date(m.createdAt);
        return t >= d14 && t < d7;
      }).length;
      const active24h = memberRows.filter((m) => new Date(m.lastSeenAt) >= d1).length;
      const active7d = memberRows.filter((m) => new Date(m.lastSeenAt) >= d7).length;
      const active30d = memberRows.filter((m) => new Date(m.lastSeenAt) >= d30).length;

      const growthPct =
        prev7d > 0 ? `${(((new7d - prev7d) / prev7d) * 100).toFixed(1)}%` : new7d > 0 ? '+100%' : '0%';
      const growthEmoji = new7d >= prev7d ? '📈' : '📉';

      return await sendCard(
        formatBotCard({
          theme: 'ranking',
          title: `📈 Group Growth Trend — ${escapeHtml(group.title)}`,
          statusBadge: `${growthEmoji} ${growthPct}`,
          lines: [
            `👥 <b>Live Members:</b> <b>${liveTotal.toLocaleString('en-US')}</b>`,
            `👁️ <b>Observed Members:</b> <b>${memberRows.length}</b>`,
            `🆕 <b>New (Last 7d):</b> <b>+${new7d}</b> (prev 7d: +${prev7d})`,
            `⚡ <b>Active:</b> 24h: <b>${active24h}</b> · 7d: <b>${active7d}</b> · 30d: <b>${active30d}</b>`,
            `💬 <b>Tracked Messages:</b> <b>${Number(msgSumRows[0]?.totalMsgs || 0).toLocaleString('en-US')}</b>`,
            `🏆 <b>Ranking Points:</b> <b>${Number(msgSumRows[0]?.totalPts || 0).toLocaleString('en-US')}</b>`,
            `⚠️ <b>Warnings (7d):</b> <b>${Number(warnRows[0]?.cnt || 0)}</b>`,
            `🧾 <b>Logged Events (7d):</b> <b>${Number(evtRows[0]?.cnt || 0)}</b>`,
            '',
            '<i>Tip: Run <code>/graphic</code> for the 14-day visual chart!</i>',
          ],
        })
      );
    }

    return { handled: false, failed: false, reason: 'exp_passthrough', command: cmd };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[ExpertSuite] /${cmd} error:`, msg);
    return { handled: false, failed: true, reason: `exp_error:${cmd}:${msg}`, command: cmd };
  }
}

// ============================================================
// CALLBACK HANDLER (`exp:*`)
// ============================================================

export async function handleExpertSuiteCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('exp:')) return { handled: false, reason: 'not_exp' };
  const parts = data.split(':');
  const action = parts[1];
  const from = callback.from;
  const msg = callback.message;

  try {
    if (action === 'inact') {
      const op = parts[2];
      const bid = parts[3];
      const batch = await readSetting<PendingInactiveBatch | null>(`inact_batch:${bid}`, null);
      if (!batch) {
        await answerTelegramCallbackQuery(callback.id, 'Inactive list expired.', true);
        return { handled: true, reason: 'inact_expired' };
      }

      const isAdmin = await isGroupAdminOrOwner({
        chatId: batch.chatId,
        userId: from.id,
        username: from.username,
      });
      if (!isAdmin) {
        await answerTelegramCallbackQuery(callback.id, 'Group Admins Only!', true);
        return { handled: true, reason: 'inact_not_admin' };
      }

      await writeSetting(`inact_batch:${bid}`, null);

      if (op === 'cancel') {
        await answerTelegramCallbackQuery(callback.id, 'Cancelled.');
        if (msg) {
          await editTelegramMessageText({
            chatId: msg.chat.id,
            messageId: msg.message_id,
            parseMode: 'HTML',
            text: '❌ Inactive cleanup cancelled.',
          }).catch(() => {});
        }
        return { handled: true, reason: 'inact_cancelled' };
      }

      let done = 0;
      let skipped = 0;
      for (const uidStr of batch.userIds) {
        const uid = Number(uidStr);
        if (!Number.isSafeInteger(uid) || uid <= 0) {
          skipped++;
          continue;
        }
        const prot = await isGroupAdminOrOwner({ chatId: batch.chatId, userId: uid }).catch(() => true);
        if (prot) {
          skipped++;
          continue;
        }
        if (op === 'kick') {
          const r = await banTelegramChatMember({
            chatId: batch.chatId,
            userId: uid,
            untilDateUnix: Math.floor(Date.now() / 1000) + 60,
          }).catch(() => ({ ok: false }));
          if (r.ok) done++;
          else skipped++;
        } else if (op === 'mute') {
          const r = await restrictTelegramChatMember({
            chatId: batch.chatId,
            userId: uid,
            untilDateUnix: Math.floor(Date.now() / 1000) + 7 * 86_400,
            permissions: { can_send_messages: false },
          }).catch(() => ({ ok: false }));
          if (r.ok) done++;
          else skipped++;
        }
      }

      await answerTelegramCallbackQuery(callback.id, `Processed ${done} inactive member(s)!`);
      if (msg) {
        await editTelegramMessageText({
          chatId: msg.chat.id,
          messageId: msg.message_id,
          parseMode: 'HTML',
          text:
            op === 'kick'
              ? `👢 <b>Inactive Kick Complete</b>\n• Kicked: <b>${done}</b>\n• Skipped/Protected: <b>${skipped}</b>`
              : `🔇 <b>Inactive Mute Complete (7d)</b>\n• Muted: <b>${done}</b>\n• Skipped/Protected: <b>${skipped}</b>`,
        }).catch(() => {});
      }
      return { handled: true, reason: `inact_${op}_done` };
    }

    await answerTelegramCallbackQuery(callback.id);
    return { handled: true, reason: 'exp_noop' };
  } catch (err) {
    console.error('[ExpertSuite] Callback error:', err);
    await answerTelegramCallbackQuery(callback.id, 'Action failed.').catch(() => {});
    return { handled: true, reason: 'exp_cb_error' };
  }
}
