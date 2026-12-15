import crypto from 'crypto';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { and, desc, eq, ilike, lte, or, sql } from 'drizzle-orm';
import { db } from '../db';
import {
  auditLogs,
  featureRequests,
  groupFilters,
  groups,
  groupSettings,
  groupUserStats,
  groupWarnings,
  moderationLogs,
  tgGroupEvents,
  tgGroupSecurityConfig,
  tgPlayableGames,
  tgScheduledTasks,
  tgUserProfiles,
} from '../db/schema';
import { escapeHtml } from './bot-leaderboard.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import {
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  editTelegramMessageText,
  getTelegramChatAdministrators,
  isPermanentTelegramSendError,
  isTelegramChatAdministrator,
  sendTelegramDocumentBuffer,
  sendTelegramMessage,
  verifyAndFetchTelegramGroup,
} from './telegram.ts';
import { executeScheduledQuizTask } from './advanced-quiz-system.ts';
import { isAuthorizedTelegramAdmin } from './broadcast';
import { isBotOwner } from './group-removal-system';
import { handleCleanCommand } from './group-cleaner';
import {
  awardUserCoinsAndXp,
  ensureTgUserProfile,
  formatUserLabel,
  goldHeader,
} from './bot-ultimate-economy';
import { createFeatureRequest } from './updates';
import {
  buildTranslationTargetKeyboard,
  extractTranslateTargetAndText,
  formatKawaiiTranslationError,
  formatKawaiiTranslationMessage,
  translateTextSmart,
} from './translate-helper.ts';
import { trackChallengeActivity } from './challenge-system.ts';
import { checkPassiveAchievementsOnMessage } from './community-upgrade-system.ts';

export interface UltimateSuiteResult {
  handled: boolean;
  failed?: boolean;
  reason?: string;
  command: string;
  replyMessageId?: number;
}

// ============================================================
// 61 NEW SUITE COMMANDS (ZERO COLLISION WITH EXISTING COMMANDS)
// ============================================================

export const ULTIMATE_SUITE_COMMAND_NAMES = new Set<string>([
  // AI Assistant (9 — /ask, /ai, /clearai, /aichat, /setpersona preserved in ai-chatbot.ts)
  'chat',
  'translate',
  'summarize',
  'grammar',
  'define',
  'wiki',
  'code',
  'caption',
  'story',
  'explain',
  'rewrite',
  // Group Admin & Security (15)
  'members',
  'slowmode',
  'clearwarns',
  'afk',
  'unfilter',
  'antibot',
  'antiraid',
  'antiforward',
  'antichannel',
  'blacklist',
  'whitelist',
  'captcha',
  'securityreport',
  'antifake',
  'adminlog',
  // Events, Polls & Automation (23)
  'event',
  'events',
  'tournament',
  'join',
  'winner',
  'giveaway',
  'participants',
  'pollgame',
  'poll',
  'vote',
  'suggestions',
  'schedule',
  'reminder',
  'reminders',
  'autopost',
  'autoresponse',
  'greeting',
  'setlanguage',
  'settheme',
  'setrankstyle',
  'setprefix',
  // Owner Panel Extras (7 — /backup preserved in bot-admin-commands.ts; broadcast* in broadcast-commands.ts)
  'ownerstats',
  'botstats',
  'userlookup',
  'grouplookup',
  'uptime',
  'exportstats',
  'clean',
  // Support & Info (7)
  'about',
  'privacy',
  'contactowner',
  'reportbug',
  'suggestfeature',
  'faq',
  'ruleshelp',
]);

// ============================================================
// FAST IN-MEMORY CACHES FOR ZERO-OVERHEAD LIVE ENFORCEMENT
// ============================================================

const processStartedAtMs = Date.now();
const aiRateLimitMap = new Map<string, number>();
const slowmodeLastMsgMap = new Map<string, number>();

const afkUsersCache = new Set<string>();
let afkCacheLoaded = false;

const securityConfigCache = new Map<
  string,
  { expiresAt: number; cfg: typeof tgGroupSecurityConfig.$inferSelect | null }
>();
const SECURITY_CACHE_TTL_MS = 30_000;

async function ensureAfkCacheLoaded(): Promise<void> {
  if (afkCacheLoaded) return;
  afkCacheLoaded = true;
  try {
    const rows = await db
      .select({ telegramUserId: tgUserProfiles.telegramUserId })
      .from(tgUserProfiles)
      .where(sql`${tgUserProfiles.afkSince} IS NOT NULL`)
      .limit(500);
    for (const r of rows) afkUsersCache.add(r.telegramUserId);
  } catch {
    // Non-fatal
  }
}

async function getSecurityConfigCached(
  chatId: string
): Promise<typeof tgGroupSecurityConfig.$inferSelect | null> {
  const hit = securityConfigCache.get(chatId);
  if (hit && hit.expiresAt > Date.now()) return hit.cfg;
  const [row] = await db
    .select()
    .from(tgGroupSecurityConfig)
    .where(eq(tgGroupSecurityConfig.chatId, chatId))
    .limit(1);
  securityConfigCache.set(chatId, {
    expiresAt: Date.now() + SECURITY_CACHE_TTL_MS,
    cfg: row ?? null,
  });
  return row ?? null;
}

async function upsertSecurityConfig(
  chatId: string,
  groupId: number | null,
  patch: Partial<typeof tgGroupSecurityConfig.$inferInsert>
): Promise<typeof tgGroupSecurityConfig.$inferSelect> {
  const existing = await getSecurityConfigCached(chatId);
  let row: typeof tgGroupSecurityConfig.$inferSelect;
  if (!existing) {
    const [inserted] = await db
      .insert(tgGroupSecurityConfig)
      .values({
        chatId,
        groupId,
        ...patch,
        updatedAt: new Date(),
      })
      .returning();
    row = inserted;
  } else {
    const [updated] = await db
      .update(tgGroupSecurityConfig)
      .set({
        ...(groupId ? { groupId } : {}),
        ...patch,
        updatedAt: new Date(),
      })
      .where(eq(tgGroupSecurityConfig.chatId, chatId))
      .returning();
    row = updated;
  }
  securityConfigCache.set(chatId, {
    expiresAt: Date.now() + SECURITY_CACHE_TTL_MS,
    cfg: row,
  });
  return row;
}

// ============================================================
// REAL GEMINI AI HELPER (NO FAKE FALLBACKS)
// ============================================================

const AI_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;

async function runGeminiPrompt(
  userId: string,
  systemInstruction: string,
  userPrompt: string
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return {
      ok: false,
      error:
        'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY to enable AI Assistant commands.',
    };
  }

  const lastTs = aiRateLimitMap.get(userId) || 0;
  const elapsed = Date.now() - lastTs;
  if (elapsed < 4000) {
    return {
      ok: false,
      error: `Please wait ${Math.ceil((4000 - elapsed) / 1000)}s before sending another AI request.`,
    };
  }
  aiRateLimitMap.set(userId, Date.now());

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  let lastError = 'AI service temporarily unavailable.';
  for (const model of AI_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: userPrompt.slice(0, 3000),
        config: {
          systemInstruction,
          maxOutputTokens: 700,
          ...(model === 'gemini-4-hydrogen'
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
        },
      });
      const text = (response.text || '').trim();
      if (text) return { ok: true, text: text.slice(0, 3500) };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  return { ok: false, error: `AI request could not be completed: ${lastError.slice(0, 180)}` };
}

// ============================================================
// ADMIN AUTHORIZATION HELPER FOR GROUP COMMANDS
// ============================================================

async function verifyGroupAdminOrOwner(
  chatId: string | number,
  userId: number,
  username?: string,
  senderChatId?: number | string
): Promise<boolean> {
  if (
    userId === 1087968824 &&
    senderChatId !== undefined &&
    String(senderChatId) === String(chatId)
  ) {
    return true;
  }
  if (await isBotOwner(userId, username)) return true;
  const plat = await isAuthorizedTelegramAdmin(userId, username);
  if (plat.authorized) return true;
  const tgAdmin = await isTelegramChatAdministrator(chatId, userId);
  return tgAdmin.isAdmin;
}

// ============================================================
// TIME PARSER (e.g. "10m", "2h", "1d", "30s")
// ============================================================

function parseDurationToMs(token: string): number | null {
  const m = token.trim().toLowerCase().match(/^(\d+)(s|m|h|d)$/);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2];
  if (unit === 's') return Math.min(n, 86400) * 1000;
  if (unit === 'm') return Math.min(n, 43200) * 60_000;
  if (unit === 'h') return Math.min(n, 720) * 3_600_000;
  if (unit === 'd') return Math.min(n, 30) * 86_400_000;
  return null;
}

function formatDurationMs(ms: number): string {
  const totalSec = Math.max(1, Math.floor(ms / 1000));
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const parts: string[] = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  if (s || parts.length === 0) parts.push(`${s}s`);
  return parts.join(' ');
}

// ============================================================
// EVENT RENDERER
// ============================================================

function renderEventCard(ev: typeof tgGroupEvents.$inferSelect) {
  const parts = Array.isArray(ev.participantsJson) ? ev.participantsJson : [];
  const opts = Array.isArray(ev.optionsJson) ? ev.optionsJson : [];
  const typeLabel = ev.eventType.toUpperCase();
  const lines = [
    goldHeader(`${typeLabel} #${ev.id}`, ev.title),
    '',
    ev.description ? `📝 ${escapeHtml(ev.description)}` : '',
    `👑 <b>Host:</b> ${escapeHtml(ev.creatorName)}`,
    `📌 <b>Status:</b> <b>${ev.status === 'active' ? '🟢 OPEN' : '🏁 CLOSED'}</b>`,
    `👥 <b>Participants:</b> <code>${parts.length}</code>`,
  ].filter(Boolean);

  if (opts.length > 0) {
    lines.push('', '<b>📊 Live Votes:</b>');
    opts.forEach((opt, idx) => {
      const count = parts.filter((p) => p.optionIndex === idx).length;
      const pct = parts.length > 0 ? Math.round((count / parts.length) * 100) : 0;
      lines.push(`  ${idx + 1}. <b>${escapeHtml(opt)}</b> — <code>${count}</code> vote(s) (${pct}%)`);
    });
  }

  if (ev.winnerJson) {
    lines.push('', `🏆 <b>Winner:</b> <b>${escapeHtml(ev.winnerJson.name)}</b>`);
  }

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  if (ev.status === 'active') {
    if (opts.length > 0) {
      opts.forEach((opt, idx) => {
        keyboard.push([
          {
            text: `🗳️ Vote: ${opt.slice(0, 28)}`,
            callback_data: `uev:vote:${ev.id}:${idx}`,
          },
        ]);
      });
    } else {
      keyboard.push([
        { text: `✅ Join ${typeLabel} (${parts.length})`, callback_data: `uev:join:${ev.id}` },
      ]);
    }
    keyboard.push([{ text: '🏆 Pick Winner / Close', callback_data: `uev:pick:${ev.id}` }]);
  }

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

function renderSecurityReport(
  chatId: string,
  title: string,
  cfg: typeof tgGroupSecurityConfig.$inferSelect | null
) {
  const on = (b?: boolean | null) => (b ? '🟢 ON' : '⚫ OFF');
  const lines = [
    goldHeader('GROUP SECURITY REPORT', title),
    '',
    `🤖 <b>Anti-Bot:</b> ${on(cfg?.antiBot)}`,
    `🛡️ <b>Anti-Raid:</b> ${on(cfg?.antiRaid)}`,
    `↪️ <b>Anti-Forward:</b> ${on(cfg?.antiForward)}`,
    `📢 <b>Anti-Channel:</b> ${on(cfg?.antiChannel)}`,
    `🕵️ <b>Anti-Fake:</b> ${on(cfg?.antiFake)}`,
    `🔐 <b>Join Captcha:</b> ${on(cfg?.captchaEnabled)}`,
    `⏱️ <b>Bot Slowmode:</b> <code>${cfg?.slowmodeSeconds ?? 0}s</code>`,
    `🚫 <b>Blacklist Words:</b> <code>${cfg?.blacklistWordsJson?.length ?? 0}</code>`,
    `✅ <b>Whitelist Domains:</b> <code>${cfg?.whitelistDomainsJson?.length ?? 0}</code>`,
    `💬 <b>Auto-Responses:</b> <code>${cfg?.autoResponsesJson?.length ?? 0}</code>`,
    `🎨 <b>Theme / Style:</b> ${escapeHtml(cfg?.theme || 'Black & Gold')} · ${escapeHtml(cfg?.rankStyle || 'Luxury Card')}`,
    `🌐 <b>Language / Prefix:</b> <code>${escapeHtml(cfg?.language || 'en')}</code> · <code>${escapeHtml(cfg?.commandPrefix || '/')}</code>`,
  ];

  const keyboard = [
    [
      { text: `Anti-Bot: ${cfg?.antiBot ? 'ON' : 'OFF'}`, callback_data: `usec:toggle:${chatId}:antiBot` },
      { text: `Anti-Raid: ${cfg?.antiRaid ? 'ON' : 'OFF'}`, callback_data: `usec:toggle:${chatId}:antiRaid` },
    ],
    [
      { text: `Anti-Forward: ${cfg?.antiForward ? 'ON' : 'OFF'}`, callback_data: `usec:toggle:${chatId}:antiForward` },
      { text: `Anti-Channel: ${cfg?.antiChannel ? 'ON' : 'OFF'}`, callback_data: `usec:toggle:${chatId}:antiChannel` },
    ],
    [
      { text: `Anti-Fake: ${cfg?.antiFake ? 'ON' : 'OFF'}`, callback_data: `usec:toggle:${chatId}:antiFake` },
      { text: `Captcha: ${cfg?.captchaEnabled ? 'ON' : 'OFF'}`, callback_data: `usec:toggle:${chatId}:captchaEnabled` },
    ],
  ];

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard: keyboard } };
}

// ============================================================
// MAIN SUITE COMMAND HANDLER
// ============================================================

export async function handleUltimateSuiteCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<UltimateSuiteResult> {
  const { command, rawArgsText, args, message } = params;
  const chatId = String(message.chat.id);
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const from = message.from;

  if (!from) {
    return { handled: false, command, reason: 'missing_sender' };
  }

  // Delegate /clean directly to dedicated group-cleaner.ts
  if (command === 'clean') {
    const res = await handleCleanCommand({
      chat: message.chat,
      from: message.from,
      messageId: message.message_id,
    });
    return { handled: res.handled, command: 'clean', reason: res.reason };
  }

  const senderId = String(from.id);
  const senderName = formatUserLabel(from);
  const replyToId = isGroup ? message.message_id : undefined;

  let replyText = '';
  let replyMarkup: Record<string, unknown> | undefined;
  let alreadySentMessageId: number | undefined;

  const ensureGroup = async () => (isGroup ? await params.ensureGroupRegistered(chatId) : null);

  try {
    switch (command) {
      // ============================================================
      // 1. REAL GEMINI AI ASSISTANT COMMANDS (9)
      // ============================================================
      case 'translate': {
        const quoted = message.reply_to_message?.text || message.reply_to_message?.caption || '';
        const parsedTr = extractTranslateTargetAndText({
          args: rawArgsText.trim() ? rawArgsText.trim().split(/\s+/) : [],
          rawArgsText,
          replyText: quoted,
        });

        if (!parsedTr.sourceText) {
          replyText = `${goldHeader('KRISH TRANSLATE', 'Auto-Detect & Multi-Language')}\n\n💡 <b>Usage:</b> <code>/translate hindi Hello everyone, welcome!</code>\nOr reply to any message with <code>/translate en</code> or <code>/translate</code>.`;
          break;
        }

        const trRes = await translateTextSmart({
          sourceText: parsedTr.sourceText,
          targetLang: parsedTr.targetLang,
          explicitLang: parsedTr.explicitLang,
        });

        if (!trRes.ok || !trRes.translated) {
          replyText = formatKawaiiTranslationError(
            trRes.error || 'Translation provider could not process the request.'
          );
          break;
        }

        replyText = formatKawaiiTranslationMessage({
          originalText: parsedTr.sourceText,
          translatedText: trRes.translated,
          detectedSourceLang: trRes.detectedSourceLang,
          targetLang: trRes.targetLang,
        });
        replyMarkup = buildTranslationTargetKeyboard({
          sourceText: parsedTr.sourceText,
          currentTargetLang: trRes.targetLang,
        });
        break;
      }

      case 'chat':
      case 'summarize':
      case 'grammar':
      case 'define':
      case 'wiki':
      case 'code':
      case 'caption':
      case 'story':
      case 'explain':
      case 'rewrite': {
        const quoted = message.reply_to_message?.text || message.reply_to_message?.caption || '';
        const input = rawArgsText.trim() || quoted.trim();

        if (!input) {
          const hints: Record<string, string> = {
            chat: '<code>/chat How do I grow my Telegram community?</code>',
            summarize: '<code>/summarize &lt;long text&gt;</code> (or reply to a message)',
            grammar: '<code>/grammar I has went to market yesterday</code>',
            define: '<code>/define algorithm</code>',
            wiki: '<code>/wiki Albert Einstein</code>',
            code: '<code>/code Python function to sort a list of dicts</code>',
            caption: '<code>/caption Royal gold sunset in Dubai</code>',
            story: '<code>/story A brave knight in a neon cyber city</code>',
            explain: '<code>/explain how group XP ranking works</code> (or reply to a message)',
            rewrite: '<code>/rewrite welcome new members to our chat</code> (or reply to a message)',
          };
          replyText = `${goldHeader(`AI ${command.toUpperCase()}`, 'Powered by live Gemini AI')}\n\n💡 <b>Usage:</b> ${hints[command]}`;
          break;
        }

        const systemPrompts: Record<string, string> = {
          chat: 'You are a concise, helpful, intelligent assistant inside a Telegram group. Reply cleanly in plain text without heavy markdown.',
          summarize: 'Summarize the following text into 3-5 clear, concise bullet points.',
          grammar: 'Fix all grammar, spelling, and clarity issues in the user text. Return the corrected version followed by 1-2 brief notes on key fixes.',
          define: 'Provide a crisp dictionary-style definition, part of speech, and one example sentence for the given word or term.',
          wiki: 'Provide a concise, factual encyclopedia-style overview (1-2 short paragraphs + 3 key facts) of the topic.',
          code: 'Write clean, working, well-commented code answering the user programming request. Keep explanations brief.',
          caption: 'Write 3 catchy, high-engagement social media / Telegram captions with relevant hashtags for the given topic.',
          story: 'Write an engaging, creative short story (2-3 crisp paragraphs) based on the user prompt.',
          explain: 'Explain the given concept, term, or message in simple, beginner-friendly plain language with 1 concise example.',
          rewrite: 'Rewrite the provided text so it is clearer, polished, natural, and well-structured while keeping the original meaning.',
        };

        const aiRes = await runGeminiPrompt(senderId, systemPrompts[command], input);
        if (!aiRes.ok) {
          replyText = `${goldHeader(`AI ${command.toUpperCase()}`)}\n\n⚠️ ${escapeHtml(aiRes.error)}`;
        } else {
          replyText = [
            goldHeader(`AI ${command.toUpperCase()}`, `Requested by ${senderName}`),
            '',
            escapeHtml(aiRes.text),
          ].join('\n');
        }
        break;
      }

      // ============================================================
      // 2. GROUP ADMIN & SECURITY COMMANDS (15)
      // ============================================================
      case 'members': {
        if (!isGroup) {
          replyText = `${goldHeader('GROUP MEMBERS')}\nRun <code>/members</code> inside a Telegram group.`;
          break;
        }
        const grp = await ensureGroup();
        const verified = await verifyAndFetchTelegramGroup(chatId);
        const liveCount = verified.ok ? verified.group.memberCount : grp?.memberCount ?? 0;
        const adminsRes = await getTelegramChatAdministrators(chatId);
        const adminsCount = adminsRes.ok ? adminsRes.admins.length : 0;

        let activeTracked = 0;
        if (grp) {
          const [cnt] = await db
            .select({ c: sql<number>`count(*)::int` })
            .from(groupUserStats)
            .where(eq(groupUserStats.groupId, grp.id));
          activeTracked = cnt?.c ?? 0;
        }

        replyText = [
          goldHeader('LIVE GROUP MEMBERS', message.chat.title || 'Telegram Group'),
          '',
          `👥 <b>Total Telegram Members:</b> <code>${liveCount.toLocaleString()}</code>`,
          `🛡️ <b>Group Administrators:</b> <code>${adminsCount}</code>`,
          `⚡ <b>Active Ranked Members:</b> <code>${activeTracked.toLocaleString()}</code>`,
        ].join('\n');
        break;
      }

      case 'afk': {
        const reason = rawArgsText.trim() || 'Away from keyboard';
        await ensureTgUserProfile(from);
        await db
          .update(tgUserProfiles)
          .set({ afkReason: reason.slice(0, 140), afkSince: new Date(), updatedAt: new Date() })
          .where(eq(tgUserProfiles.telegramUserId, senderId));
        afkUsersCache.add(senderId);
        replyText = `${goldHeader('AFK STATUS SET')}\n\n🌙 <b>${escapeHtml(senderName)}</b> is now AFK.\n💬 <b>Reason:</b> <i>${escapeHtml(reason)}</i>`;
        break;
      }

      case 'slowmode': {
        if (!isGroup) {
          replyText = `${goldHeader('SLOWMODE')}\nRun <code>/slowmode &lt;seconds|off&gt;</code> inside a group.`;
          break;
        }
        if (!(await verifyGroupAdminOrOwner(chatId, from.id, from.username))) {
          replyText = '⛔ Only group administrators can configure <code>/slowmode</code>.';
          break;
        }
        const grp = await ensureGroup();
        const val = (args[0] || '').toLowerCase();
        const secs = val === 'off' || val === '0' ? 0 : parseInt(val, 10);
        if (!Number.isFinite(secs) || secs < 0 || secs > 300) {
          replyText = `${goldHeader('BOT SLOWMODE')}\n<b>Usage:</b> <code>/slowmode &lt;0-300|off&gt;</code>\nExample: <code>/slowmode 10</code> (deletes rapid repeat messages from non-admins within 10s).`;
          break;
        }
        await upsertSecurityConfig(chatId, grp?.id ?? null, { slowmodeSeconds: secs });
        const { setTelegramChatSlowMode } = await import('./telegram.ts');
        const { updateGroupMessagePolicy, logModerationAction } = await import('./message-retention.ts');
        const tgSlowRes = await setTelegramChatSlowMode({ chatId, seconds: secs });
        if (grp) {
          await updateGroupMessagePolicy({
            groupId: grp.id,
            telegramChatId: String(chatId),
            patch: { slowModeSeconds: secs },
            updatedByTelegramId: String(from.id),
          });
          await logModerationAction({
            groupId: grp.id,
            telegramChatId: String(chatId),
            action: 'slowmode_updated',
            actorTelegramId: String(from.id),
            actorName: senderName,
            reason: `Slowmode set to ${secs}s (Telegram native sync: ${tgSlowRes.ok ? 'OK' : tgSlowRes.error || 'fallback'})`,
          });
        }
        replyText =
          secs === 0
            ? `${goldHeader('SLOWMODE DISABLED')}\n✅ Slowmode has been turned <b>OFF</b> (Telegram API &amp; Bot policy synced).`
            : `${goldHeader('SLOWMODE ENABLED')}\n⏱️ Members must wait <b>${secs}s</b> between messages.\n• Telegram Slow Mode Sync: <b>${tgSlowRes.ok ? 'Active' : 'Bot-enforced fallback (' + escapeHtml(tgSlowRes.error || 'restricted') + ')'}</b>`;
        break;
      }

      case 'clearwarns': {
        if (!isGroup) {
          replyText = `${goldHeader('CLEAR WARNINGS')}\nRun <code>/clearwarns</code> inside a group (reply to a user or pass <code>all</code>).`;
          break;
        }
        if (!(await verifyGroupAdminOrOwner(chatId, from.id, from.username))) {
          replyText = '⛔ Only group administrators can run <code>/clearwarns</code>.';
          break;
        }
        const grp = await ensureGroup();
        if (!grp) {
          replyText = 'Group is not registered yet.';
          break;
        }
        const targetReply = message.reply_to_message?.from;
        if (args[0]?.toLowerCase() === 'all') {
          const deleted = await db
            .delete(groupWarnings)
            .where(eq(groupWarnings.groupId, grp.id))
            .returning({ id: groupWarnings.id });
          replyText = `${goldHeader('ALL WARNINGS CLEARED')}\n✅ Cleared <b>${deleted.length}</b> warning record(s) in <b>${escapeHtml(grp.title)}</b>.`;
        } else if (targetReply) {
          const deleted = await db
            .delete(groupWarnings)
            .where(
              and(
                eq(groupWarnings.groupId, grp.id),
                eq(groupWarnings.targetTelegramUserId, String(targetReply.id))
              )
            )
            .returning({ id: groupWarnings.id });
          replyText = `${goldHeader('WARNINGS CLEARED')}\n✅ Cleared <b>${deleted.length}</b> warning(s) for <b>${escapeHtml(formatUserLabel(targetReply))}</b>.`;
        } else {
          replyText = `${goldHeader('CLEAR WARNINGS')}\nReply to a member with <code>/clearwarns</code> or run <code>/clearwarns all</code>.`;
        }
        break;
      }

      case 'unfilter': {
        if (!isGroup) {
          replyText = `${goldHeader('UNFILTER')}\nRun <code>/unfilter &lt;keyword&gt;</code> inside a group.`;
          break;
        }
        if (!(await verifyGroupAdminOrOwner(chatId, from.id, from.username))) {
          replyText = '⛔ Only group administrators can remove group filters.';
          break;
        }
        const grp = await ensureGroup();
        const kw = rawArgsText.trim().toLowerCase();
        if (!grp || !kw) {
          replyText = `${goldHeader('REMOVE FILTER')}\n<b>Usage:</b> <code>/unfilter &lt;keyword&gt;</code>`;
          break;
        }
        const removed = await db
          .delete(groupFilters)
          .where(and(eq(groupFilters.groupId, grp.id), eq(groupFilters.keyword, kw)))
          .returning({ id: groupFilters.id });
        replyText =
          removed.length > 0
            ? `${goldHeader('FILTER REMOVED')}\n✅ Deleted auto-filter for keyword <code>${escapeHtml(kw)}</code>.`
            : `${goldHeader('FILTER NOT FOUND')}\nNo active filter matched <code>${escapeHtml(kw)}</code>. Use <code>/filters</code> to view all.`;
        break;
      }

      case 'antibot':
      case 'antiraid':
      case 'antiforward':
      case 'antichannel':
      case 'antifake':
      case 'captcha': {
        if (!isGroup) {
          replyText = `${goldHeader(command.toUpperCase())}\nRun <code>/${command} [on|off]</code> inside a Telegram group.`;
          break;
        }
        if (!(await verifyGroupAdminOrOwner(chatId, from.id, from.username))) {
          replyText = `⛔ Only group administrators can change <code>/${command}</code>.`;
          break;
        }
        const grp = await ensureGroup();
        const existing = await getSecurityConfigCached(chatId);
        const fieldMap: Record<string, keyof typeof tgGroupSecurityConfig.$inferInsert> = {
          antibot: 'antiBot',
          antiraid: 'antiRaid',
          antiforward: 'antiForward',
          antichannel: 'antiChannel',
          antifake: 'antiFake',
          captcha: 'captchaEnabled',
        };
        const field = fieldMap[command];
        const arg = (args[0] || '').toLowerCase();
        const currentVal = Boolean(existing ? (existing as any)[field] : false);
        const nextVal = arg === 'on' ? true : arg === 'off' ? false : !currentVal;
        await upsertSecurityConfig(chatId, grp?.id ?? null, { [field]: nextVal });
        replyText = `${goldHeader(`${command.toUpperCase()} UPDATED`)}\n\n🛡️ <b>${command.toUpperCase()}</b> is now <b>${nextVal ? '🟢 ENABLED' : '⚫ DISABLED'}</b> for <b>${escapeHtml(message.chat.title || 'this group')}</b>.`;
        break;
      }

      case 'blacklist': {
        if (!isGroup) {
          replyText = `${goldHeader('WORD BLACKLIST')}\nRun inside a Telegram group.`;
          break;
        }
        const grp = await ensureGroup();
        const existing = await getSecurityConfigCached(chatId);
        const list = [...(existing?.blacklistWordsJson || [])];
        const sub = (args[0] || '').toLowerCase();
        if (!sub || sub === 'list') {
          replyText = [
            goldHeader('GROUP BLACKLIST WORDS'),
            '',
            list.length === 0
              ? '<i>No blacklisted words configured.</i>'
              : list.map((w, i) => `${i + 1}. <code>${escapeHtml(w)}</code>`).join('\n'),
            '',
            '<i>Admins: <code>/blacklist add &lt;word&gt;</code> · <code>/blacklist remove &lt;word&gt;</code></i>',
          ].join('\n');
          break;
        }
        if (!(await verifyGroupAdminOrOwner(chatId, from.id, from.username))) {
          replyText = '⛔ Only group administrators can edit the blacklist.';
          break;
        }
        const word = args.slice(1).join(' ').trim().toLowerCase();
        if (sub === 'add' && word) {
          if (!list.includes(word)) list.push(word);
          await upsertSecurityConfig(chatId, grp?.id ?? null, { blacklistWordsJson: list.slice(0, 100) });
          replyText = `${goldHeader('BLACKLIST UPDATED')}\n🚫 Added <code>${escapeHtml(word)}</code> to group blacklist. Matching messages from non-admins will be auto-deleted.`;
        } else if ((sub === 'remove' || sub === 'del') && word) {
          const next = list.filter((w) => w !== word);
          await upsertSecurityConfig(chatId, grp?.id ?? null, { blacklistWordsJson: next });
          replyText = `${goldHeader('BLACKLIST UPDATED')}\n✅ Removed <code>${escapeHtml(word)}</code> from blacklist.`;
        } else {
          replyText = '<b>Usage:</b> <code>/blacklist list</code> | <code>/blacklist add &lt;word&gt;</code> | <code>/blacklist remove &lt;word&gt;</code>';
        }
        break;
      }

      case 'whitelist': {
        if (!isGroup) {
          replyText = `${goldHeader('DOMAIN WHITELIST')}\nRun inside a Telegram group.`;
          break;
        }
        const grp = await ensureGroup();
        const existing = await getSecurityConfigCached(chatId);
        const list = [...(existing?.whitelistDomainsJson || [])];
        const sub = (args[0] || '').toLowerCase();
        if (!sub || sub === 'list') {
          replyText = [
            goldHeader('WHITELISTED DOMAINS'),
            '',
            list.length === 0
              ? '<i>No whitelisted domains configured.</i>'
              : list.map((d, i) => `${i + 1}. <code>${escapeHtml(d)}</code>`).join('\n'),
            '',
            '<i>Admins: <code>/whitelist add youtube.com</code> · <code>/whitelist remove youtube.com</code></i>',
          ].join('\n');
          break;
        }
        if (!(await verifyGroupAdminOrOwner(chatId, from.id, from.username))) {
          replyText = '⛔ Only group administrators can edit the whitelist.';
          break;
        }
        const domain = (args[1] || '').toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
        if (sub === 'add' && domain) {
          if (!list.includes(domain)) list.push(domain);
          await upsertSecurityConfig(chatId, grp?.id ?? null, { whitelistDomainsJson: list.slice(0, 50) });
          replyText = `${goldHeader('WHITELIST UPDATED')}\n✅ Added <code>${escapeHtml(domain)}</code> to allowed domains.`;
        } else if ((sub === 'remove' || sub === 'del') && domain) {
          await upsertSecurityConfig(chatId, grp?.id ?? null, {
            whitelistDomainsJson: list.filter((d) => d !== domain),
          });
          replyText = `${goldHeader('WHITELIST UPDATED')}\n✅ Removed <code>${escapeHtml(domain)}</code> from whitelist.`;
        } else {
          replyText = '<b>Usage:</b> <code>/whitelist list</code> | <code>/whitelist add &lt;domain&gt;</code> | <code>/whitelist remove &lt;domain&gt;</code>';
        }
        break;
      }

      case 'securityreport': {
        if (!isGroup) {
          replyText = `${goldHeader('SECURITY REPORT')}\nRun <code>/securityreport</code> inside a Telegram group.`;
          break;
        }
        const cfg = await getSecurityConfigCached(chatId);
        const view = renderSecurityReport(chatId, message.chat.title || 'Group', cfg);
        replyText = view.text;
        replyMarkup = view.replyMarkup;
        break;
      }

      case 'adminlog': {
        if (
          isGroup &&
          !(await verifyGroupAdminOrOwner(
            chatId,
            from.id,
            from.username,
            message.sender_chat?.id
          ))
        ) {
          replyText = '⛔ Only administrators can view <code>/adminlog</code>.';
          break;
        }
        const [modLogs, sysLogs] = await Promise.all([
          isGroup
            ? db
                .select()
                .from(moderationLogs)
                .where(eq(moderationLogs.telegramChatId, chatId))
                .orderBy(desc(moderationLogs.createdAt))
                .limit(10)
            : Promise.resolve([]),
          db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(5),
        ]);
        const lines = [goldHeader('ADMIN & MODERATION LOG', message.chat.title || 'This Chat'), ''];
        if (modLogs.length > 0) {
          lines.push('🛡️ <b>Group Moderation Actions</b>');
          for (const m of modLogs) {
            const ts = m.createdAt.toISOString().replace('T', ' ').slice(5, 16);
            const target = m.targetName ? ` → ${escapeHtml(m.targetName)}` : '';
            lines.push(`• <code>${ts}</code> — <b>${escapeHtml(m.action)}</b>${target} (by ${escapeHtml(m.actorName)})`);
          }
          lines.push('');
        }
        if (sysLogs.length > 0) {
          lines.push('⚙️ <b>System Audit Actions</b>');
          for (const l of sysLogs) {
            const ts = l.createdAt.toISOString().replace('T', ' ').slice(5, 16);
            lines.push(`• <code>${ts}</code> — <b>${escapeHtml(l.action)}</b> (${escapeHtml(l.targetType || 'system')})`);
          }
        }
        if (modLogs.length === 0 && sysLogs.length === 0) {
          lines.push('<i>No moderation or audit log entries recorded yet.</i>');
        }
        replyText = lines.join('\n');
        break;
      }

      // ============================================================
      // 3. EVENTS, TOURNAMENTS, POLLS & AUTOMATION
      // ============================================================
      case 'event':
      case 'tournament':
      case 'giveaway': {
        const title = rawArgsText.trim();
        if (!title) {
          replyText = `${goldHeader(`CREATE ${command.toUpperCase()}`)}\n<b>Usage:</b> <code>/${command} &lt;Title | optional description&gt;</code>\nExample: <code>/${command} Friday Gold Cup | Winner gets 500 coins!</code>`;
          break;
        }
        const [evTitle, ...descParts] = title.split('|').map((s) => s.trim());
        const grp = await ensureGroup();
        const [created] = await db
          .insert(tgGroupEvents)
          .values({
            chatId,
            groupId: grp?.id ?? null,
            eventType: command,
            title: evTitle.slice(0, 120),
            description: descParts.join(' | ').slice(0, 300),
            creatorTelegramId: senderId,
            creatorName: senderName,
            status: 'active',
            optionsJson: [],
            participantsJson: [],
          })
          .returning();
        const rendered = renderEventCard(created);
        replyText = rendered.text;
        replyMarkup = rendered.replyMarkup;
        break;
      }

      case 'poll':
      case 'pollgame': {
        const raw = rawArgsText.trim();
        const pieces = raw
          .split('|')
          .map((s) => s.trim())
          .filter(Boolean);
        if (pieces.length < 3) {
          replyText = `${goldHeader(`CREATE ${command.toUpperCase()}`)}\n<b>Usage:</b> <code>/${command} Question | Option 1 | Option 2 | Option 3</code>`;
          break;
        }
        const [question, ...options] = pieces;
        const grp = await ensureGroup();
        const [created] = await db
          .insert(tgGroupEvents)
          .values({
            chatId,
            groupId: grp?.id ?? null,
            eventType: command,
            title: question.slice(0, 120),
            description: command === 'pollgame' ? 'Vote for your prediction to win bonus coins!' : 'Cast your live vote below!',
            creatorTelegramId: senderId,
            creatorName: senderName,
            status: 'active',
            optionsJson: options.slice(0, 6),
            participantsJson: [],
          })
          .returning();
        const rendered = renderEventCard(created);
        replyText = rendered.text;
        replyMarkup = rendered.replyMarkup;
        break;
      }

      case 'events': {
        const activeEvents = await db
          .select()
          .from(tgGroupEvents)
          .where(and(eq(tgGroupEvents.chatId, chatId), eq(tgGroupEvents.status, 'active')))
          .orderBy(desc(tgGroupEvents.createdAt))
          .limit(10);
        const lines = [goldHeader('ACTIVE EVENTS & POLLS', message.chat.title || 'This Chat'), ''];
        if (activeEvents.length === 0) {
          lines.push('<i>No active events right now.</i>', 'Create one with <code>/event</code>, <code>/giveaway</code>, <code>/tournament</code>, or <code>/poll</code>!');
        } else {
          for (const ev of activeEvents) {
            const count = Array.isArray(ev.participantsJson) ? ev.participantsJson.length : 0;
            lines.push(
              `• <b>#${ev.id} [${ev.eventType.toUpperCase()}]</b> ${escapeHtml(ev.title)} — <code>${count}</code> joined`
            );
          }
          lines.push('', '<i>Join latest with <code>/join</code> or <code>/join &lt;id&gt;</code> · View entries with <code>/participants</code></i>');
        }
        replyText = lines.join('\n');
        break;
      }

      case 'join': {
        const targetId = args[0] ? parseInt(args[0], 10) : NaN;
        const [ev] = Number.isFinite(targetId)
          ? await db
              .select()
              .from(tgGroupEvents)
              .where(and(eq(tgGroupEvents.id, targetId), eq(tgGroupEvents.chatId, chatId)))
              .limit(1)
          : await db
              .select()
              .from(tgGroupEvents)
              .where(and(eq(tgGroupEvents.chatId, chatId), eq(tgGroupEvents.status, 'active')))
              .orderBy(desc(tgGroupEvents.createdAt))
              .limit(1);

        if (!ev || ev.status !== 'active') {
          replyText = `${goldHeader('JOIN EVENT')}\nNo open event found in this chat. Start one with <code>/event</code> or <code>/giveaway</code>!`;
          break;
        }
        const parts = Array.isArray(ev.participantsJson) ? [...ev.participantsJson] : [];
        if (parts.some((p) => p.userId === senderId)) {
          replyText = `✅ You are already registered in <b>#${ev.id} ${escapeHtml(ev.title)}</b>!`;
          break;
        }
        parts.push({ userId: senderId, name: senderName, joinedAt: new Date().toISOString() });
        await db
          .update(tgGroupEvents)
          .set({ participantsJson: parts, updatedAt: new Date() })
          .where(eq(tgGroupEvents.id, ev.id));
        replyText = `🎟️ <b>${escapeHtml(senderName)}</b> joined <b>#${ev.id} ${escapeHtml(ev.title)}</b>! Total participants: <b>${parts.length}</b>.`;
        break;
      }

      case 'vote': {
        const optNum = parseInt(args[0] || '', 10);
        const [ev] = await db
          .select()
          .from(tgGroupEvents)
          .where(
            and(
              eq(tgGroupEvents.chatId, chatId),
              eq(tgGroupEvents.status, 'active'),
              or(eq(tgGroupEvents.eventType, 'poll'), eq(tgGroupEvents.eventType, 'pollgame'))
            )
          )
          .orderBy(desc(tgGroupEvents.createdAt))
          .limit(1);
        if (!ev || !Array.isArray(ev.optionsJson) || ev.optionsJson.length === 0) {
          replyText = `${goldHeader('VOTE')}\nNo active poll in this chat. Create one with <code>/poll Question | Opt1 | Opt2</code>.`;
          break;
        }
        if (!Number.isFinite(optNum) || optNum < 1 || optNum > ev.optionsJson.length) {
          replyText = `${goldHeader('VOTE')}\n<b>Usage:</b> <code>/vote &lt;1-${ev.optionsJson.length}&gt;</code> or tap the buttons on Poll #${ev.id}.`;
          break;
        }
        const idx = optNum - 1;
        const parts = Array.isArray(ev.participantsJson) ? ev.participantsJson.filter((p) => p.userId !== senderId) : [];
        parts.push({ userId: senderId, name: senderName, optionIndex: idx, joinedAt: new Date().toISOString() });
        await db
          .update(tgGroupEvents)
          .set({ participantsJson: parts, updatedAt: new Date() })
          .where(eq(tgGroupEvents.id, ev.id));
        replyText = `🗳️ <b>${escapeHtml(senderName)}</b> voted for <b>${escapeHtml(ev.optionsJson[idx])}</b> on Poll #${ev.id}!`;
        break;
      }

      case 'participants': {
        const targetId = args[0] ? parseInt(args[0], 10) : NaN;
        const [ev] = Number.isFinite(targetId)
          ? await db
              .select()
              .from(tgGroupEvents)
              .where(and(eq(tgGroupEvents.id, targetId), eq(tgGroupEvents.chatId, chatId)))
              .limit(1)
          : await db
              .select()
              .from(tgGroupEvents)
              .where(eq(tgGroupEvents.chatId, chatId))
              .orderBy(desc(tgGroupEvents.createdAt))
              .limit(1);
        if (!ev) {
          replyText = `${goldHeader('PARTICIPANTS')}\nNo events found in this chat yet.`;
          break;
        }
        const parts = Array.isArray(ev.participantsJson) ? ev.participantsJson : [];
        const lines = [goldHeader(`PARTICIPANTS — #${ev.id}`, `${ev.title} (${parts.length})`), ''];
        if (parts.length === 0) {
          lines.push('<i>No participants yet. Run <code>/join</code> to enter!</i>');
        } else {
          parts.slice(0, 30).forEach((p, idx) => {
            lines.push(`${idx + 1}. <b>${escapeHtml(p.name)}</b>`);
          });
        }
        replyText = lines.join('\n');
        break;
      }

      case 'winner': {
        const targetId = args[0] ? parseInt(args[0], 10) : NaN;
        const [ev] = Number.isFinite(targetId)
          ? await db
              .select()
              .from(tgGroupEvents)
              .where(and(eq(tgGroupEvents.id, targetId), eq(tgGroupEvents.chatId, chatId)))
              .limit(1)
          : await db
              .select()
              .from(tgGroupEvents)
              .where(and(eq(tgGroupEvents.chatId, chatId), eq(tgGroupEvents.status, 'active')))
              .orderBy(desc(tgGroupEvents.createdAt))
              .limit(1);
        if (!ev) {
          replyText = `${goldHeader('PICK WINNER')}\nNo active event found in this chat.`;
          break;
        }
        const canPick =
          ev.creatorTelegramId === senderId ||
          (isGroup && (await verifyGroupAdminOrOwner(chatId, from.id, from.username)));
        if (!canPick) {
          replyText = '⛔ Only the event creator or a group administrator can draw a winner.';
          break;
        }
        const parts = Array.isArray(ev.participantsJson) ? ev.participantsJson : [];
        if (parts.length === 0) {
          replyText = `${goldHeader('NO PARTICIPANTS')}\nNobody has joined <b>#${ev.id} ${escapeHtml(ev.title)}</b> yet!`;
          break;
        }
        const chosen = parts[crypto.randomInt(parts.length)];
        const winnerJson = { userId: chosen.userId, name: chosen.name, announcedAt: new Date().toISOString() };
        await db
          .update(tgGroupEvents)
          .set({ status: 'completed', winnerJson, updatedAt: new Date() })
          .where(eq(tgGroupEvents.id, ev.id));
        await awardUserCoinsAndXp({
          user: { id: Number(chosen.userId) || 0, first_name: chosen.name },
          coinsDelta: 150,
          xpDelta: 60,
          txKey: `event_win_${ev.id}_${chosen.userId}`,
          txType: 'event_winner',
          description: `Winner of #${ev.id} ${ev.title}`,
        });
        replyText = [
          goldHeader('OFFICIAL EVENT WINNER 🏆', ev.title),
          '',
          `🎉 Congratulations <b>${escapeHtml(chosen.name)}</b>!`,
          `🎁 <b>Prize Credited:</b> <code>+150 coins</code> &amp; <code>+60 XP</code>`,
          `👥 Selected fairly from <b>${parts.length}</b> verified participant(s).`,
        ].join('\n');
        break;
      }

      case 'suggestions': {
        const text = rawArgsText.trim();
        if (!text) {
          const recent = await db
            .select()
            .from(featureRequests)
            .orderBy(desc(featureRequests.createdAt))
            .limit(8);
          const lines = [goldHeader('COMMUNITY SUGGESTIONS'), ''];
          if (recent.length === 0) {
            lines.push('<i>No suggestions submitted yet.</i>');
          } else {
            recent.forEach((r, idx) => {
              lines.push(`${idx + 1}. <b>${escapeHtml(r.title)}</b> [${escapeHtml(r.status)}]`);
            });
          }
          lines.push('', '<i>Submit yours: <code>/suggestions &lt;your idea&gt;</code></i>');
          replyText = lines.join('\n');
          break;
        }
        const saved = await createFeatureRequest({
          requestType: 'feature',
          title: text.slice(0, 90),
          description: text,
          priority: 'normal',
          submitterTelegramId: senderId,
          submitterTelegramUsername: from.username || null,
        });
        replyText = `${goldHeader('SUGGESTION SAVED ✅')}\n\nID: <code>#${saved.id}</code>\n“${escapeHtml(saved.description)}”`;
        break;
      }

      case 'reminder':
      case 'schedule': {
        const durToken = args[0] || '';
        const durMs = parseDurationToMs(durToken);
        const msgText = args.slice(1).join(' ').trim();
        if (!durMs || !msgText) {
          replyText = `${goldHeader(command.toUpperCase())}\n<b>Usage:</b> <code>/${command} &lt;10m|2h|1d&gt; &lt;message&gt;</code>\nExample: <code>/${command} 30m Start the Friday quiz tournament!</code>`;
          break;
        }
        const grp = await ensureGroup();
        const runAt = new Date(Date.now() + durMs);
        const [task] = await db
          .insert(tgScheduledTasks)
          .values({
            chatId,
            groupId: grp?.id ?? null,
            taskType: command,
            creatorTelegramId: senderId,
            creatorName: senderName,
            messageText: msgText.slice(0, 1000),
            runAt,
            status: 'pending',
          })
          .returning();
        replyText = [
          goldHeader(`${command.toUpperCase()} SCHEDULED ⏰`),
          '',
          `🆔 <b>Task ID:</b> <code>#${task.id}</code>`,
          `⏳ <b>Fires in:</b> <code>${formatDurationMs(durMs)}</code> (${runAt.toISOString().replace('T', ' ').slice(0, 16)} UTC)`,
          `💬 <b>Message:</b> ${escapeHtml(task.messageText)}`,
        ].join('\n');
        replyMarkup = {
          inline_keyboard: [[{ text: `❌ Cancel Task #${task.id}`, callback_data: `uev:cancel_task:${task.id}` }]],
        };
        break;
      }

      case 'autopost': {
        if (isGroup && !(await verifyGroupAdminOrOwner(chatId, from.id, from.username))) {
          replyText = '⛔ Only group administrators can configure <code>/autopost</code>.';
          break;
        }
        const durToken = args[0] || '';
        const durMs = parseDurationToMs(durToken);
        const msgText = args.slice(1).join(' ').trim();
        if (!durMs || durMs < 5 * 60_000 || !msgText) {
          replyText = `${goldHeader('RECURRING AUTOPOST')}\n<b>Usage:</b> <code>/autopost &lt;interval &gt;= 5m, e.g. 60m or 6h&gt; &lt;message&gt;</code>\nView or cancel active tasks with <code>/reminders</code>.`;
          break;
        }
        const intervalMinutes = Math.max(5, Math.round(durMs / 60_000));
        const grp = await ensureGroup();
        const runAt = new Date(Date.now() + durMs);
        const [task] = await db
          .insert(tgScheduledTasks)
          .values({
            chatId,
            groupId: grp?.id ?? null,
            taskType: 'autopost',
            creatorTelegramId: senderId,
            creatorName: senderName,
            messageText: msgText.slice(0, 1000),
            runAt,
            intervalMinutes,
            status: 'pending',
          })
          .returning();
        replyText = `${goldHeader('AUTOPOST ACTIVATED 🔁')}\n\n🆔 <b>Task #${task.id}</b>\n🔁 <b>Every:</b> <code>${intervalMinutes} minute(s)</code>\n💬 <b>Post:</b> ${escapeHtml(task.messageText)}`;
        replyMarkup = {
          inline_keyboard: [[{ text: `🛑 Stop Autopost #${task.id}`, callback_data: `uev:cancel_task:${task.id}` }]],
        };
        break;
      }

      case 'reminders': {
        const tasks = await db
          .select()
          .from(tgScheduledTasks)
          .where(and(eq(tgScheduledTasks.chatId, chatId), eq(tgScheduledTasks.status, 'pending')))
          .orderBy(tgScheduledTasks.runAt)
          .limit(12);
        const lines = [goldHeader('SCHEDULED REMINDERS & AUTOPOSTS'), ''];
        if (tasks.length === 0) {
          lines.push('<i>No pending scheduled tasks in this chat.</i>', 'Create one with <code>/reminder 15m Check leaderboard!</code>');
        } else {
          for (const t of tasks) {
            const left = Math.max(0, t.runAt.getTime() - Date.now());
            const repeatTag = t.intervalMinutes ? ` · 🔁 every ${t.intervalMinutes}m` : '';
            lines.push(
              `• <b>#${t.id} [${t.taskType}]</b> in <code>${formatDurationMs(left)}</code>${repeatTag}\n   ${escapeHtml(t.messageText.slice(0, 80))}`
            );
          }
        }
        replyText = lines.join('\n');
        break;
      }

      case 'autoresponse': {
        if (!isGroup) {
          replyText = `${goldHeader('AUTO-RESPONSE')}\nRun inside a Telegram group.`;
          break;
        }
        const grp = await ensureGroup();
        const cfg = await getSecurityConfigCached(chatId);
        const list = [...(cfg?.autoResponsesJson || [])];
        if (!rawArgsText.trim() || args[0]?.toLowerCase() === 'list') {
          const lines = [goldHeader('GROUP AUTO-RESPONSES'), ''];
          if (list.length === 0) {
            lines.push('<i>No auto-responses configured.</i>');
          } else {
            list.forEach((ar, i) => {
              lines.push(`${i + 1}. <code>${escapeHtml(ar.trigger)}</code> → ${escapeHtml(ar.reply)}`);
            });
          }
          lines.push('', '<i>Admins: <code>/autoresponse trigger | reply text</code> · <code>/autoresponse remove trigger</code></i>');
          replyText = lines.join('\n');
          break;
        }
        if (!(await verifyGroupAdminOrOwner(chatId, from.id, from.username))) {
          replyText = '⛔ Only group administrators can configure auto-responses.';
          break;
        }
        if (args[0]?.toLowerCase() === 'remove') {
          const trig = args.slice(1).join(' ').trim().toLowerCase();
          await upsertSecurityConfig(chatId, grp?.id ?? null, {
            autoResponsesJson: list.filter((a) => a.trigger !== trig),
          });
          replyText = `${goldHeader('AUTO-RESPONSE REMOVED')}\n✅ Deleted trigger <code>${escapeHtml(trig)}</code>.`;
          break;
        }
        const [trigRaw, ...repParts] = rawArgsText.split('|');
        const trigger = (trigRaw || '').trim().toLowerCase();
        const reply = repParts.join('|').trim();
        if (!trigger || !reply) {
          replyText = '<b>Usage:</b> <code>/autoresponse keyword | reply text</code>';
          break;
        }
        const next = list.filter((a) => a.trigger !== trigger);
        next.push({ trigger: trigger.slice(0, 60), reply: reply.slice(0, 300) });
        await upsertSecurityConfig(chatId, grp?.id ?? null, { autoResponsesJson: next.slice(0, 50) });
        replyText = `${goldHeader('AUTO-RESPONSE SAVED ✅')}\nWhen someone writes <code>${escapeHtml(trigger)}</code>, bot replies:\n<i>${escapeHtml(reply)}</i>`;
        break;
      }

      case 'greeting':
      case 'setlanguage':
      case 'settheme':
      case 'setrankstyle':
      case 'setprefix': {
        if (!isGroup) {
          replyText = `${goldHeader(command.toUpperCase())}\nRun <code>/${command} &lt;value&gt;</code> inside a group.`;
          break;
        }
        if (!(await verifyGroupAdminOrOwner(chatId, from.id, from.username))) {
          replyText = `⛔ Only group administrators can change <code>/${command}</code>.`;
          break;
        }
        const val = rawArgsText.trim();
        if (!val) {
          const usageMap: Record<string, string> = {
            greeting: '<code>/greeting Welcome to our Royal Group, {user}!</code>',
            setlanguage: '<code>/setlanguage en</code> (or <code>hi</code>, <code>hinglish</code>, <code>es</code>)',
            settheme: '<code>/settheme Black & Gold</code> (or <code>Obsidian</code>, <code>Emerald</code>)',
            setrankstyle: '<code>/setrankstyle Luxury Card</code> (or <code>Compact</code>, <code>Neon</code>)',
            setprefix: '<code>/setprefix /</code> (or <code>!</code>, <code>.</code>)',
          };
          replyText = `${goldHeader(command.toUpperCase())}\n<b>Usage:</b> ${usageMap[command]}`;
          break;
        }
        const grp = await ensureGroup();
        const patch =
          command === 'greeting'
            ? { greetingText: val.slice(0, 400) }
            : command === 'setlanguage'
            ? { language: val.slice(0, 20) }
            : command === 'settheme'
            ? { theme: val.slice(0, 40) }
            : command === 'setrankstyle'
            ? { rankStyle: val.slice(0, 40) }
            : { commandPrefix: val.slice(0, 3) };
        await upsertSecurityConfig(chatId, grp?.id ?? null, patch);
        if (command === 'greeting' && grp) {
          await db
            .update(groupSettings)
            .set({ welcomeMessage: val.slice(0, 400), welcomeEnabled: true, updatedAt: new Date() })
            .where(eq(groupSettings.groupId, grp.id));
        }
        replyText = `${goldHeader('GROUP SETTING UPDATED ✅')}\n<b>${command}</b> saved as: <code>${escapeHtml(val.slice(0, 120))}</code>`;
        break;
      }

      // ============================================================
      // 4. OWNER PANEL EXTRAS (6 + /clean handled above)
      // ============================================================
      case 'ownerstats':
      case 'botstats': {
        if (!(await isBotOwner(from.id, from.username))) {
          replyText = '⛔ <b>Owner Authorization Required</b> — This command is restricted to the bot owner.';
          break;
        }
        const [gAgg] = await db
          .select({
            total: sql<number>`count(*)::int`,
            active: sql<number>`count(*) filter (where ${groups.isActive} = true)::int`,
            members: sql<number>`coalesce(sum(${groups.memberCount}), 0)::int`,
            events: sql<number>`coalesce(sum(${groups.totalVerifiedEvents}), 0)::int`,
          })
          .from(groups);
        const [uAgg] = await db
          .select({
            profiles: sql<number>`count(*)::int`,
            vips: sql<number>`count(*) filter (where ${tgUserProfiles.isVip} = true)::int`,
            coins: sql<number>`coalesce(sum(${tgUserProfiles.coins}), 0)::int`,
          })
          .from(tgUserProfiles);
        const [gameAgg] = await db
          .select({
            total: sql<number>`count(*)::int`,
            active: sql<number>`count(*) filter (where ${tgPlayableGames.status} = 'active')::int`,
          })
          .from(tgPlayableGames);

        const memMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
        replyText = [
          goldHeader(command === 'ownerstats' ? 'OWNER CONTROL TELEMETRY' : 'LIVE BOT STATISTICS'),
          '',
          `👥 <b>Groups:</b> <code>${gAgg?.active ?? 0}</code> active / <code>${gAgg?.total ?? 0}</code> total`,
          `🌐 <b>Tracked Members:</b> <code>${(gAgg?.members ?? 0).toLocaleString()}</code>`,
          `⚡ <b>Verified Events:</b> <code>${(gAgg?.events ?? 0).toLocaleString()}</code>`,
          `👤 <b>Economy Profiles:</b> <code>${uAgg?.profiles ?? 0}</code> (VIPs: <code>${uAgg?.vips ?? 0}</code>)`,
          `💰 <b>Total Virtual Coins:</b> <code>${(uAgg?.coins ?? 0).toLocaleString()}</code>`,
          `🎮 <b>Games Played:</b> <code>${gameAgg?.total ?? 0}</code> (Active: <code>${gameAgg?.active ?? 0}</code>)`,
          `⏱️ <b>Process Uptime:</b> <code>${formatDurationMs(Date.now() - processStartedAtMs)}</code> · RAM: <code>${memMb} MB</code>`,
        ].join('\n');
        break;
      }

      case 'uptime': {
        const upMs = Date.now() - processStartedAtMs;
        const memMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
        replyText = [
          goldHeader('SYSTEM UPTIME & HEALTH'),
          '',
          `🟢 <b>Status:</b> Online &amp; Operational`,
          `⏱️ <b>Uptime:</b> <code>${formatDurationMs(upMs)}</code>`,
          `🧠 <b>Memory (RSS):</b> <code>${memMb} MB</code>`,
          `📅 <b>Server UTC:</b> <code>${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC</code>`,
        ].join('\n');
        break;
      }

      case 'userlookup': {
        if (!(await isBotOwner(from.id, from.username))) {
          replyText = '⛔ Owner authorization required for <code>/userlookup</code>.';
          break;
        }
        const q = rawArgsText.trim().replace(/^@/, '');
        if (!q) {
          replyText = '<b>Usage:</b> <code>/userlookup &lt;telegram_id|username&gt;</code>';
          break;
        }
        const [u] = await db
          .select()
          .from(tgUserProfiles)
          .where(or(eq(tgUserProfiles.telegramUserId, q), ilike(tgUserProfiles.username, q)))
          .limit(1);
        if (!u) {
          replyText = `${goldHeader('USER LOOKUP')}\nNo profile found matching <code>${escapeHtml(q)}</code>.`;
          break;
        }
        replyText = [
          goldHeader('OWNER USER LOOKUP', u.firstName),
          '',
          `🆔 <b>Telegram ID:</b> <code>${escapeHtml(u.telegramUserId)}</code>`,
          `👤 <b>Username:</b> ${u.username ? `@${escapeHtml(u.username)}` : '<i>None</i>'}`,
          `💰 <b>Coins:</b> <code>${u.coins.toLocaleString()}</code> · <b>XP:</b> <code>${u.xp.toLocaleString()}</code> (Lv.${u.level})`,
          `⭐ <b>Rep / Karma:</b> <code>${u.repPoints}</code> / <code>${u.karmaPoints}</code>`,
          `🔥 <b>Streak:</b> <code>${u.streakDays}d</code> (Best ${u.bestStreak}d) · <b>VIP:</b> ${u.isVip ? '👑 Yes' : 'No'}`,
          `🔗 <b>Referrals:</b> <code>${u.referralCount}</code>`,
        ].join('\n');
        break;
      }

      case 'grouplookup': {
        if (!(await isBotOwner(from.id, from.username))) {
          replyText = '⛔ Owner authorization required for <code>/grouplookup</code>.';
          break;
        }
        const q = rawArgsText.trim().replace(/^@/, '');
        if (!q) {
          replyText = '<b>Usage:</b> <code>/grouplookup &lt;chat_id|username|title&gt;</code>';
          break;
        }
        const [g] = await db
          .select()
          .from(groups)
          .where(
            or(
              eq(groups.telegramChatId, q),
              ilike(groups.username, q),
              ilike(groups.title, `%${q}%`)
            )
          )
          .limit(1);
        if (!g) {
          replyText = `${goldHeader('GROUP LOOKUP')}\nNo registered group matched <code>${escapeHtml(q)}</code>.`;
          break;
        }
        replyText = [
          goldHeader('OWNER GROUP LOOKUP', g.title),
          '',
          `🆔 <b>DB ID:</b> <code>${g.id}</code> · <b>Chat ID:</b> <code>${escapeHtml(g.telegramChatId)}</code>`,
          `🔗 <b>Username:</b> ${g.username ? `@${escapeHtml(g.username)}` : '<i>Private</i>'}`,
          `👥 <b>Members:</b> <code>${g.memberCount.toLocaleString()}</code>`,
          `🏆 <b>All-Time Rank:</b> <code>${g.allTimeRank ? `#${g.allTimeRank}` : 'Unranked'}</code> (${Number(g.allTimeScore).toFixed(2)} pts)`,
          `⚙️ <b>Bot Status:</b> <code>${escapeHtml(g.botStatus)}</code> · Active: <b>${g.isActive ? 'Yes' : 'No'}</b>`,
        ].join('\n');
        break;
      }

      case 'exportstats': {
        if (!(await isBotOwner(from.id, from.username))) {
          replyText = '⛔ Owner authorization required for <code>/exportstats</code>.';
          break;
        }
        const allGroups = await db
          .select()
          .from(groups)
          .orderBy(desc(groups.allTimeScore))
          .limit(200);
        const csv = [
          'id,telegram_chat_id,title,username,members,all_time_score,verified_events,is_active',
          ...allGroups.map((g) =>
            [
              g.id,
              g.telegramChatId,
              `"${g.title.replace(/"/g, '""')}"`,
              g.username || '',
              g.memberCount,
              g.allTimeScore,
              g.totalVerifiedEvents,
              g.isActive,
            ].join(',')
          ),
        ].join('\n');
        const doc = await sendTelegramDocumentBuffer({
          chatId,
          filename: `krish-pro-stats-${new Date().toISOString().slice(0, 10)}.csv`,
          mimeType: 'text/csv',
          content: csv,
          caption: `👑 <b>KRISH PRO Full Stats Export</b>\nExported <b>${allGroups.length}</b> group record(s) from PostgreSQL.`,
          parseMode: 'HTML',
          replyToMessageId: replyToId,
        });
        if (doc.ok) {
          alreadySentMessageId = doc.messageId;
        } else {
          replyText = `⚠️ Export failed: ${escapeHtml(doc.error)}`;
        }
        break;
      }

      // ============================================================
      // 5. SUPPORT & INFO COMMANDS (7)
      // ============================================================
      case 'about': {
        replyText = [
          goldHeader('ABOUT KRISH GROUP RANKING PRO', 'Ultimate All-in-One Telegram Platform'),
          '',
          '👑 <b>KRISH GROUP RANKING PRO</b> combines verified real-time group leaderboards, 20 playable inline games, virtual coin economy, Gemini AI assistant, advanced group moderation &amp; security, broadcasts, and Cloud SQL persistence.',
          '',
          '⚡ <b>Explore:</b> <code>/help</code> · <code>/rankings</code> · <code>/shop</code> · <code>/mines</code> · <code>/faq</code>',
        ].join('\n');
        break;
      }

      case 'privacy': {
        replyText = [
          goldHeader('PRIVACY & DATA POLICY'),
          '',
          '🔒 We store only public Telegram identifiers (chat IDs, user IDs, display names/usernames) and aggregate ranking/game/economy statistics required for bot functionality.',
          '🚫 We never sell user data, never store private messages outside explicit AI/support commands, and never access DMs unless you interact with the bot.',
          '🧹 Group admins or the bot owner can remove a group from tracking at any time.',
        ].join('\n');
        break;
      }

      case 'contactowner': {
        const ownerHandle = (process.env.BOT_OWNER_USERNAME || process.env.TELEGRAM_ADMIN_USERNAMES || '')
          .split(',')[0]
          ?.trim()
          .replace(/^@/, '');
        replyText = [
          goldHeader('CONTACT BOT OWNER'),
          '',
          ownerHandle
            ? `👑 <b>Official Owner:</b> @${escapeHtml(ownerHandle)}`
            : '👑 <b>Support Channel:</b> Submit a direct ticket below!',
          '🐛 Report bugs via <code>/reportbug &lt;details&gt;</code>',
          '💡 Suggest features via <code>/suggestfeature &lt;idea&gt;</code>',
        ].join('\n');
        break;
      }

      case 'reportbug': {
        const details = rawArgsText.trim();
        if (!details || details.length < 6) {
          replyText = `${goldHeader('REPORT A BUG')}\n<b>Usage:</b> <code>/reportbug &lt;describe the issue&gt;</code>`;
          break;
        }
        const saved = await createFeatureRequest({
          requestType: 'bug',
          title: `[BUG] ${details.slice(0, 80)}`,
          description: details,
          priority: 'high',
          submitterTelegramId: senderId,
          submitterTelegramUsername: from.username || null,
        });
        replyText = `${goldHeader('BUG REPORT LOGGED 🐛')}\n\n🆔 <b>Ticket:</b> <code>#${saved.id}</code>\n📝 “${escapeHtml(saved.description)}”\n\n<i>Saved to PostgreSQL for the engineering team.</i>`;
        break;
      }

      case 'suggestfeature': {
        const idea = rawArgsText.trim();
        if (!idea || idea.length < 6) {
          replyText = `${goldHeader('SUGGEST A FEATURE')}\n<b>Usage:</b> <code>/suggestfeature &lt;your feature idea&gt;</code>`;
          break;
        }
        const saved = await createFeatureRequest({
          requestType: 'feature',
          title: idea.slice(0, 90),
          description: idea,
          priority: 'normal',
          submitterTelegramId: senderId,
          submitterTelegramUsername: from.username || null,
        });
        replyText = `${goldHeader('FEATURE SUGGESTION SAVED 💡')}\n\n🆔 <b>Ticket:</b> <code>#${saved.id}</code>\n📝 “${escapeHtml(saved.description)}”\n\n<i>Thank you for helping improve KRISH GROUP RANKING PRO!</i>`;
        break;
      }

      case 'faq': {
        replyText = [
          goldHeader('FREQUENTLY ASKED QUESTIONS', 'Select a topic below'),
          '',
          '🏆 <b>How do rankings work?</b> Verified group messages, active participants, joins, and games build live daily/weekly/monthly/all-time scores.',
          '🎮 <b>How do I play games?</b> Run <code>/mines</code>, <code>/quiz</code>, <code>/tictactoe</code>, <code>/connect4</code>, <code>/2048</code>, or <code>/blackjack</code> right in chat!',
          '💰 <b>How do I earn coins?</b> Claim <code>/daily</code>, <code>/work</code>, win games, or share your <code>/referral</code> link!',
        ].join('\n');
        replyMarkup = {
          inline_keyboard: [
            [
              { text: '🏆 Ranking FAQ', callback_data: 'usup:faq:ranking' },
              { text: '🎮 Games FAQ', callback_data: 'usup:faq:games' },
            ],
            [
              { text: '💰 Economy FAQ', callback_data: 'usup:faq:economy' },
              { text: '🛡️ Security FAQ', callback_data: 'usup:faq:security' },
            ],
          ],
        };
        break;
      }

      case 'ruleshelp': {
        replyText = [
          goldHeader('GROUP RULES & MODERATION GUIDE'),
          '',
          '📜 <b>Rules &amp; Welcome:</b> <code>/setrules</code> · <code>/rules</code> · <code>/greeting</code> · <code>/setwelcome</code>',
          '🛡️ <b>Protection:</b> <code>/antibot</code> · <code>/antiraid</code> · <code>/antiforward</code> · <code>/antichannel</code> · <code>/captcha</code> · <code>/blacklist</code> · <code>/slowmode</code>',
          '⚖️ <b>Moderation:</b> <code>/warn</code> · <code>/clearwarns</code> · <code>/mute</code> · <code>/kick</code> · <code>/ban</code> · <code>/purge</code>',
          '📊 <b>Overview:</b> Run <code>/securityreport</code> in any group to inspect and toggle all defenses with inline buttons!',
        ].join('\n');
        break;
      }

      default:
        return { handled: false, command, reason: 'unhandled_suite_command' };
    }
  } catch (err) {
    console.error(`[UltimateSuite] /${command} error:`, err);
    replyText = `${goldHeader('COMMAND ERROR')}\n⚠️ Unable to process <code>/${escapeHtml(command)}</code> right now. Please try again shortly.`;
  }

  if (alreadySentMessageId) {
    return { handled: true, command, replyMessageId: alreadySentMessageId };
  }

  if (replyText) {
    const sent = await sendTelegramMessage({
      chatId,
      text: replyText,
      parseMode: 'HTML',
      replyToMessageId: replyToId,
      replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok && !isPermanentTelegramSendError(sent),
      reason: sent.ok ? `ultimate_suite:${command}` : `ultimate_suite_send_failed:${command}:${sent.errorCode ?? 'err'}`,
      command,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  return { handled: true, command };
}

// ============================================================
// INLINE CALLBACK HANDLER (uev:*, usec:*, usup:*)
// ============================================================

export async function handleUltimateSuiteCallback(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  const chatId = callback.message?.chat.id ? String(callback.message.chat.id) : null;
  const messageId = callback.message?.message_id;
  const actorId = String(callback.from.id);
  const actorName = formatUserLabel(callback.from);

  // 1. EVENTS & TASKS (uev:*)
  if (data.startsWith('uev:')) {
    const parts = data.split(':');
    const action = parts[1];
    const targetId = parseInt(parts[2] || '0', 10);

    if (!Number.isInteger(targetId) || targetId <= 0) {
      await answerTelegramCallbackQuery(callback.id, 'Invalid or expired button.', true);
      return { handled: true, reason: 'uev_invalid_id' };
    }

    if (action === 'cancel_task') {
      const [task] = await db
        .select()
        .from(tgScheduledTasks)
        .where(eq(tgScheduledTasks.id, targetId))
        .limit(1);
      if (!task) {
        await answerTelegramCallbackQuery(callback.id, 'Task not found.', true);
        return { handled: true, reason: 'uev_task_missing' };
      }
      const allowed =
        task.creatorTelegramId === actorId ||
        (chatId ? await verifyGroupAdminOrOwner(chatId, callback.from.id, callback.from.username) : false);
      if (!allowed) {
        await answerTelegramCallbackQuery(callback.id, 'Only the creator or an admin can cancel this task.', true);
        return { handled: true, reason: 'uev_task_denied' };
      }
      await db
        .update(tgScheduledTasks)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(eq(tgScheduledTasks.id, targetId));
      if (chatId && messageId) {
        await editTelegramMessageText({
          chatId,
          messageId,
          parseMode: 'HTML',
          text: `${goldHeader('SCHEDULED TASK CANCELLED')}\n🛑 Task <code>#${targetId}</code> has been cancelled by <b>${escapeHtml(actorName)}</b>.`,
        });
      }
      await answerTelegramCallbackQuery(callback.id, 'Task cancelled.');
      return { handled: true, reason: 'uev_task_cancelled' };
    }

    const [ev] = await db
      .select()
      .from(tgGroupEvents)
      .where(eq(tgGroupEvents.id, targetId))
      .limit(1);
    if (!ev || !chatId || !messageId) {
      await answerTelegramCallbackQuery(callback.id, 'Event not found.', true);
      return { handled: true, reason: 'uev_not_found' };
    }
    if (ev.status !== 'active') {
      await answerTelegramCallbackQuery(callback.id, 'This event or poll is already closed.', true);
      return { handled: true, reason: 'uev_closed' };
    }

    if (action === 'join') {
      const list = Array.isArray(ev.participantsJson) ? [...ev.participantsJson] : [];
      if (list.some((p) => p.userId === actorId)) {
        await answerTelegramCallbackQuery(callback.id, 'You already joined this event!', true);
        return { handled: true, reason: 'uev_dup_join' };
      }
      list.push({ userId: actorId, name: actorName, joinedAt: new Date().toISOString() });
      const [updated] = await db
        .update(tgGroupEvents)
        .set({ participantsJson: list, updatedAt: new Date() })
        .where(eq(tgGroupEvents.id, ev.id))
        .returning();
      const rendered = renderEventCard(updated);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: rendered.text,
        parseMode: 'HTML',
        replyMarkup: rendered.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, '🎟️ Successfully joined!');
      return { handled: true, reason: 'uev_joined' };
    }

    if (action === 'vote') {
      const optIdx = parseInt(parts[3] || '0', 10);
      const list = Array.isArray(ev.participantsJson)
        ? ev.participantsJson.filter((p) => p.userId !== actorId)
        : [];
      list.push({ userId: actorId, name: actorName, optionIndex: optIdx, joinedAt: new Date().toISOString() });
      const [updated] = await db
        .update(tgGroupEvents)
        .set({ participantsJson: list, updatedAt: new Date() })
        .where(eq(tgGroupEvents.id, ev.id))
        .returning();
      const rendered = renderEventCard(updated);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: rendered.text,
        parseMode: 'HTML',
        replyMarkup: rendered.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, '🗳️ Vote recorded!');
      return { handled: true, reason: 'uev_voted' };
    }

    if (action === 'close') {
      const canClose =
        ev.creatorTelegramId === actorId ||
        (await verifyGroupAdminOrOwner(chatId, callback.from.id, callback.from.username));
      if (!canClose) {
        await answerTelegramCallbackQuery(
          callback.id,
          'Only the creator or a group admin can close this poll/event.',
          true
        );
        return { handled: true, reason: 'uev_close_denied' };
      }
      const [updated] = await db
        .update(tgGroupEvents)
        .set({ status: 'closed', updatedAt: new Date() })
        .where(eq(tgGroupEvents.id, ev.id))
        .returning();
      const rendered = renderEventCard(updated);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: rendered.text,
        parseMode: 'HTML',
        replyMarkup: rendered.replyMarkup,
      });
      await answerTelegramCallbackQuery(
        callback.id,
        ev.eventType === 'poll' ? '📊 Poll closed!' : '📅 Event closed!'
      );
      return { handled: true, reason: 'uev_closed_by_actor' };
    }

    if (action === 'pick') {
      const canPick =
        ev.creatorTelegramId === actorId ||
        (await verifyGroupAdminOrOwner(chatId, callback.from.id, callback.from.username));
      if (!canPick) {
        await answerTelegramCallbackQuery(callback.id, 'Only the event host or a group admin can close/pick a winner.', true);
        return { handled: true, reason: 'uev_pick_denied' };
      }
      const list = Array.isArray(ev.participantsJson) ? ev.participantsJson : [];
      const chosen = list.length > 0 ? list[crypto.randomInt(list.length)] : null;
      const winnerJson = chosen
        ? { userId: chosen.userId, name: chosen.name, announcedAt: new Date().toISOString() }
        : null;
      const [updated] = await db
        .update(tgGroupEvents)
        .set({ status: 'completed', winnerJson, updatedAt: new Date() })
        .where(eq(tgGroupEvents.id, ev.id))
        .returning();
      if (chosen) {
        await awardUserCoinsAndXp({
          user: { id: Number(chosen.userId) || 0, first_name: chosen.name },
          coinsDelta: 150,
          xpDelta: 60,
          txKey: `event_win_${ev.id}_${chosen.userId}`,
          txType: 'event_winner',
          description: `Winner of #${ev.id} ${ev.title}`,
        });
      }
      const rendered = renderEventCard(updated);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: rendered.text,
        parseMode: 'HTML',
        replyMarkup: rendered.replyMarkup,
      });
      await answerTelegramCallbackQuery(
        callback.id,
        chosen ? `🏆 Winner: ${chosen.name} (+150 coins)!` : 'Event closed.'
      );
      return { handled: true, reason: 'uev_picked' };
    }
  }

  // 2. SECURITY TOGGLES & CAPTCHA (usec:*)
  if (data.startsWith('usec:')) {
    const parts = data.split(':');
    const action = parts[1];

    if (action === 'toggle' && chatId && messageId) {
      const targetChatId = parts[2];
      const field = parts[3] as
        | 'antiBot'
        | 'antiRaid'
        | 'antiForward'
        | 'antiChannel'
        | 'antiFake'
        | 'captchaEnabled';
      if (!(await verifyGroupAdminOrOwner(targetChatId, callback.from.id, callback.from.username))) {
        await answerTelegramCallbackQuery(callback.id, '⛔ Group admin authorization required.', true);
        return { handled: true, reason: 'usec_denied' };
      }
      const curr = await getSecurityConfigCached(targetChatId);
      const nextVal = !Boolean(curr ? (curr as any)[field] : false);
      const updated = await upsertSecurityConfig(targetChatId, curr?.groupId ?? null, { [field]: nextVal });
      const cbChatTitle = (callback.message?.chat as { title?: string } | undefined)?.title || 'Group';
      const view = renderSecurityReport(targetChatId, cbChatTitle, updated);
      await editTelegramMessageText({
        chatId,
        messageId,
        text: view.text,
        parseMode: 'HTML',
        replyMarkup: view.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, `${field}: ${nextVal ? 'ON' : 'OFF'}`);
      return { handled: true, reason: `usec_toggle:${field}` };
    }

    if (action === 'captcha_ok' && chatId && messageId) {
      const targetUserId = parts[2];
      if (targetUserId !== actorId) {
        await answerTelegramCallbackQuery(callback.id, 'This verification button is for the newly joined member.', true);
        return { handled: true, reason: 'usec_captcha_wrong_user' };
      }
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: `✅ <b>${escapeHtml(actorName)}</b> passed human verification! Welcome to the group!`,
      });
      await answerTelegramCallbackQuery(callback.id, '✅ Verified!');
      return { handled: true, reason: 'usec_captcha_passed' };
    }
  }

  // 3. SUPPORT FAQ NAV (usup:*)
  if (data.startsWith('usup:faq:') && chatId && messageId) {
    const topic = data.slice('usup:faq:'.length);
    const bodyMap: Record<string, string> = {
      ranking:
        '🏆 <b>Ranking System FAQ</b>\n\n• <code>/rankings</code>, <code>/top10</code>, <code>/top20</code>, <code>/weeklytop</code>, <code>/monthlytop</code>, <code>/alltime</code> pull live verified scores from Cloud SQL.\n• <code>/rankcompare</code> compares two groups head-to-head.\n• <code>/halloffame</code> &amp; <code>/season</code> track seasonal champions.',
      games:
        '🎮 <b>Playable Games FAQ</b>\n\n• 20 real games with persistent state: <code>/mines</code>, <code>/tictactoe</code>, <code>/connect4</code>, <code>/2048</code>, <code>/blackjack</code>, <code>/memorygame</code>, <code>/numberpuzzle</code>, <code>/reaction</code>, <code>/quiz</code>, <code>/trivia</code>, <code>/mathgame</code>, <code>/emojiquiz</code>, <code>/flagquiz</code>, <code>/capitalquiz</code>, <code>/riddle</code>, <code>/wordgame</code>, <code>/scramble</code>, <code>/fasttype</code>, <code>/wordchain</code>, <code>/guessnumber</code>.\n• Every win credits virtual coins, XP, and group game points!',
      economy:
        '💰 <b>Virtual Economy FAQ</b>\n\n• Earn free virtual coins via <code>/daily</code>, <code>/weeklybonus</code>, <code>/work</code>, <code>/beg</code>, games, and <code>/referral</code>.\n• Spend coins in <code>/shop</code> using <code>/buy</code> or inline buttons, send gifts via <code>/pay</code>, and climb <code>/richlist</code>.',
      security:
        '🛡️ <b>Group Security FAQ</b>\n\n• Admins can run <code>/securityreport</code> for a 1-tap toggle dashboard covering Anti-Bot, Anti-Raid, Anti-Forward, Anti-Channel, Anti-Fake, and Join Captcha.\n• Add blocked words via <code>/blacklist add &lt;word&gt;</code> or set bot slowmode via <code>/slowmode 10</code>.',
    };
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: `${goldHeader('FAQ CENTER')}\n\n${bodyMap[topic] || bodyMap.ranking}`,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🏆 Ranking', callback_data: 'usup:faq:ranking' },
            { text: '🎮 Games', callback_data: 'usup:faq:games' },
          ],
          [
            { text: '💰 Economy', callback_data: 'usup:faq:economy' },
            { text: '🛡️ Security', callback_data: 'usup:faq:security' },
          ],
        ],
      },
    });
    await answerTelegramCallbackQuery(callback.id, `FAQ: ${topic}`);
    return { handled: true, reason: `usup_faq:${topic}` };
  }

  return { handled: false, reason: 'not_ultimate_suite' };
}

// ============================================================
// LIVE INCOMING AFK & GROUP SECURITY ENFORCEMENT
// ============================================================

export async function handleIncomingUltimateSecurityAndAfk(
  message: TelegramMessage
): Promise<{ blocked: boolean }> {
  const from = message.from;
  if (!from || from.is_bot) return { blocked: false };

  const chatId = String(message.chat.id);
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const senderId = String(from.id);

  // 1. AFK Return & Reply Notice (zero DB queries when sender/replied user not in afkUsersCache)
  await ensureAfkCacheLoaded();
  if (afkUsersCache.has(senderId) && !(message.text || '').trim().toLowerCase().startsWith('/afk')) {
    afkUsersCache.delete(senderId);
    const [prof] = await db
      .select({ afkSince: tgUserProfiles.afkSince })
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, senderId))
      .limit(1);
    await db
      .update(tgUserProfiles)
      .set({ afkReason: null, afkSince: null, updatedAt: new Date() })
      .where(eq(tgUserProfiles.telegramUserId, senderId));
    const away = prof?.afkSince ? formatDurationMs(Date.now() - prof.afkSince.getTime()) : 'a while';
    await sendTelegramMessage({
      chatId,
      replyToMessageId: isGroup ? message.message_id : undefined,
      parseMode: 'HTML',
      text: `☀️ Welcome back, <b>${escapeHtml(formatUserLabel(from))}</b>! You were AFK for <code>${away}</code>.`,
    });
  }

  const repliedId = message.reply_to_message?.from?.id
    ? String(message.reply_to_message.from.id)
    : null;
  if (repliedId && repliedId !== senderId && afkUsersCache.has(repliedId)) {
    const [prof] = await db
      .select({ afkReason: tgUserProfiles.afkReason, afkSince: tgUserProfiles.afkSince, firstName: tgUserProfiles.firstName })
      .from(tgUserProfiles)
      .where(eq(tgUserProfiles.telegramUserId, repliedId))
      .limit(1);
    if (prof?.afkSince) {
      const away = formatDurationMs(Date.now() - prof.afkSince.getTime());
      await sendTelegramMessage({
        chatId,
        replyToMessageId: message.message_id,
        parseMode: 'HTML',
        text: `🌙 <b>${escapeHtml(prof.firstName)}</b> is currently AFK (<code>${away}</code> ago): <i>${escapeHtml(prof.afkReason || 'Away')}</i>`,
      });
    }
  }

  if (!isGroup) return { blocked: false };

  // 2. Group Security Config Enforcement (cached 30s)
  const cfg = await getSecurityConfigCached(chatId);
  const rawText = (message.text || message.caption || '').trim();
  const anyMsg = message as unknown as Record<string, any>;

  if (cfg) {
    // Captcha prompt for new joiners
    const newChatMembers = (
      message as unknown as {
        new_chat_members?: Array<{ id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string }>;
      }
    ).new_chat_members;
    if (cfg.captchaEnabled && Array.isArray(newChatMembers) && newChatMembers.length > 0) {
      for (const member of newChatMembers) {
        if (member.is_bot) continue;
        await sendTelegramMessage({
          chatId,
          parseMode: 'HTML',
          text: `🔐 <b>Welcome ${escapeHtml(formatUserLabel(member))}!</b>\nPlease tap the button below to confirm you are human.`,
          replyMarkup: {
            inline_keyboard: [
              [{ text: '✅ I am Human — Verify Me', callback_data: `usec:captcha_ok:${member.id}` }],
            ],
          },
        });
      }
    }

    const hasSecurityRuleActive =
      cfg.antiForward ||
      cfg.antiChannel ||
      cfg.slowmodeSeconds > 0 ||
      (Array.isArray(cfg.blacklistWordsJson) && cfg.blacklistWordsJson.length > 0);

    if (hasSecurityRuleActive) {
      const isAdmin = await verifyGroupAdminOrOwner(chatId, from.id, from.username);
      if (!isAdmin) {
        if (cfg.antiForward && (anyMsg.forward_origin || anyMsg.forward_from || anyMsg.forward_from_chat)) {
          await deleteTelegramMessage({ chatId, messageId: message.message_id });
          return { blocked: true };
        }
        if (cfg.antiChannel && anyMsg.sender_chat && anyMsg.sender_chat.type === 'channel') {
          await deleteTelegramMessage({ chatId, messageId: message.message_id });
          return { blocked: true };
        }
        if (cfg.slowmodeSeconds > 0) {
          const key = `${chatId}:${senderId}`;
          const prev = slowmodeLastMsgMap.get(key) || 0;
          if (Date.now() - prev < cfg.slowmodeSeconds * 1000) {
            await deleteTelegramMessage({ chatId, messageId: message.message_id });
            return { blocked: true };
          }
          slowmodeLastMsgMap.set(key, Date.now());
        }
        if (rawText && Array.isArray(cfg.blacklistWordsJson) && cfg.blacklistWordsJson.length > 0) {
          const lower = rawText.toLowerCase();
          if (cfg.blacklistWordsJson.some((w) => w && lower.includes(w.toLowerCase()))) {
            await deleteTelegramMessage({ chatId, messageId: message.message_id });
            return { blocked: true };
          }
        }
      }
    }

    // 3. Auto-Responses (non-commands)
    if (rawText && !rawText.startsWith('/') && Array.isArray(cfg.autoResponsesJson) && cfg.autoResponsesJson.length > 0) {
      const lower = rawText.toLowerCase();
      const match = cfg.autoResponsesJson.find((ar) => ar.trigger && lower.includes(ar.trigger));
      if (match) {
        await sendTelegramMessage({
          chatId,
          replyToMessageId: message.message_id,
          parseMode: 'HTML',
          text: escapeHtml(match.reply),
        });
      }
    }
  }

  // 4. Passive Group Challenge & Milestone Badge Tracking (non-commands, non-blocked)
  if (rawText && !rawText.startsWith('/')) {
    void trackChallengeActivity({ chatId, metric: 'messages', user: from, increment: 1 }).catch(() => {});
    void checkPassiveAchievementsOnMessage({ chatId, user: from }).catch(() => {});
  }

  return { blocked: false };
}

// ============================================================
// PERSISTENT SCHEDULED TASK DISPATCHER (SURVIVES CLOUD RUN RESTARTS)
// ============================================================

let schedulerTimer: NodeJS.Timeout | null = null;
let schedulerRunning = false;

async function tickScheduledTasks(): Promise<void> {
  if (schedulerRunning) return;
  schedulerRunning = true;
  try {
    const due = await db
      .select()
      .from(tgScheduledTasks)
      .where(and(eq(tgScheduledTasks.status, 'pending'), lte(tgScheduledTasks.runAt, new Date())))
      .orderBy(tgScheduledTasks.runAt)
      .limit(10);

    for (const row of due) {
      // Atomically claim task so concurrent instances / overlapping ticks never double-execute
      const [task] = await db
        .update(tgScheduledTasks)
        .set({ status: 'running', updatedAt: new Date() })
        .where(and(eq(tgScheduledTasks.id, row.id), eq(tgScheduledTasks.status, 'pending')))
        .returning();
      if (!task) continue;

      try {
        if (task.taskType === 'quiz_schedule') {
          await executeScheduledQuizTask(task);
          await db
            .update(tgScheduledTasks)
            .set({ status: 'sent', updatedAt: new Date() })
            .where(eq(tgScheduledTasks.id, task.id));
          continue;
        }

        const header =
          task.taskType === 'autopost'
            ? '🔁 <b>SCHEDULED AUTOPOST</b>'
            : task.taskType === 'reminder'
            ? `⏰ <b>REMINDER</b> (by ${escapeHtml(task.creatorName)})`
            : `📅 <b>SCHEDULED MESSAGE</b>`;
        await sendTelegramMessage({
          chatId: task.chatId,
          parseMode: 'HTML',
          text: `${header}\n\n${escapeHtml(task.messageText)}`,
        });

        if (task.taskType === 'autopost' && task.intervalMinutes && task.intervalMinutes >= 5) {
          const nextRun = new Date(Date.now() + task.intervalMinutes * 60_000);
          await db
            .update(tgScheduledTasks)
            .set({ status: 'pending', runAt: nextRun, updatedAt: new Date() })
            .where(eq(tgScheduledTasks.id, task.id));
        } else {
          await db
            .update(tgScheduledTasks)
            .set({ status: 'sent', updatedAt: new Date() })
            .where(eq(tgScheduledTasks.id, task.id));
        }
      } catch (taskErr) {
        console.warn(`[UltimateSuite] scheduled task #${task.id} failed:`, taskErr);
        await db
          .update(tgScheduledTasks)
          .set({ status: 'failed', updatedAt: new Date() })
          .where(eq(tgScheduledTasks.id, task.id));
      }
    }
  } catch (err) {
    console.warn('[UltimateSuite] scheduler tick error:', err);
  } finally {
    schedulerRunning = false;
  }
}

export function startUltimateTaskScheduler(): void {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    void tickScheduledTasks();
  }, 30_000);
}

export function stopUltimateTaskScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
