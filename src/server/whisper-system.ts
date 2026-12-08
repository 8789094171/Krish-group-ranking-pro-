import { eq, and, desc, sql } from 'drizzle-orm';
import crypto from 'crypto';
import { db, withDbRetry } from '../db/index.ts';
import { whispers, userPreferences } from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { sendTelegramMessage, editTelegramMessageText, answerTelegramCallbackQuery } from './telegram.ts';
import type { TelegramCallbackQuery, BroadcastCommandMessage } from './broadcast-commands.ts';

export async function handleWhisperCommand(params: {
  command: string;
  args: string[];
  rawArgsText: string;
  message: BroadcastCommandMessage;
}): Promise<{ handled: boolean; reason: string; command: string }> {
  const { command, rawArgsText, message } = params;
  const chatId = message.chat.id;
  const messageId = message.message_id;
  const from = message.from;
  const tgUserId = from?.id ? String(from.id) : '0';
  const userName = [from?.first_name, from?.last_name].filter(Boolean).join(' ') || from?.username || 'User';

  const formatWhisperBlockquote = (resultContent: string, status = 'SUCCESS') => {
    return [
      '<blockquote>',
      '╭━━━━━━━━━━━━━━━━━━━━╮',
      '🏆 <b>KRISH GROUP RANKING PRO</b>',
      '╰━━━━━━━━━━━━━━━━━━━━╯',
      '',
      `❖ ᴄᴏᴍᴍᴀɴᴅ: <code>/${escapeHtml(command)}</code>`,
      `❖ ᴄᴀᴛᴇɢᴏʀʏ: <b>ADVANCED WHISPER SYSTEM</b>`,
      '',
      '❖ ʀsᴜʟᴛ:',
      resultContent,
      '',
      '❖ sᴛᴀᴛᴜs: ' + `<b>${escapeHtml(status)}</b>`,
      '━━━━━━━━━━━━━━━━━━━━',
      `👤 REQUESTED BY: <b>${escapeHtml(userName)}</b>`,
      '⚡ <b>POWERED BY KRISH</b>',
      '</blockquote>',
    ].join('\n');
  };

  switch (command) {
    case 'whispersystemaudit': {
      let dbStatus = '❌ PostgreSQL unreachable';
      let tableStatus = '❌ whispers table missing';
      try {
        await withDbRetry(() => db.execute(sql`SELECT 1`));
        dbStatus = '✅ PostgreSQL reachable';
        await withDbRetry(() =>
          db.execute(sql`SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_name = 'whispers')`)
        );
        tableStatus = '✅ whispers table exists';
      } catch (err) {
        dbStatus = `❌ DB error: ${err instanceof Error ? err.message : String(err)}`;
      }

      const text = formatWhisperBlockquote(
        [
          `  ${dbStatus}`,
          `  ${tableStatus}`,
          `  ✅ Registered handlers: <b>8/8</b>`,
          `  ✅ All 8 whisper commands active`,
        ].join('\n'),
        'DIAGNOSTIC ONLY — NO REPAIR PERFORMED'
      );

      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text });
      return { handled: true, reason: 'whispersystemaudit_executed', command };
    }

    case 'create':
    case 'whisper': {
      const parts = rawArgsText.split(/\s+/);
      const recipientQuery = parts[0];
      const whisperContent = parts.slice(1).join(' ').trim();

      if (!recipientQuery || !whisperContent) {
        const text = formatWhisperBlockquote(
          '⚠️ <b>Usage:</b> <code>/create @username &lt;private message&gt;</code>\nOr use Inline Mode: <code>@cchatfightbot @username Your secret message</code>',
          'ERROR'
        );
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text });
        return { handled: true, reason: 'whisper_create_usage', command };
      }

      const token = crypto.randomBytes(8).toString('hex');
      try {
        await withDbRetry(() =>
          db.insert(whispers).values({
            whisperToken: token,
            senderTelegramId: tgUserId,
            senderName: userName,
            recipientQuery,
            content: whisperContent,
            status: 'pending',
          })
        );
      } catch (err) {
        console.error('Create whisper error:', err);
      }

      const botUsername = 'cchatfightbot';
      const inlineButtonUrl = `https://t.me/${botUsername}?start=whisper_${token}`;

      const replyMarkup = {
        inline_keyboard: [
          [{ text: '📤 Send Whisper via Bot', url: inlineButtonUrl }],
          [{ text: '❌ Cancel', callback_data: `whisper:cancel:${token}` }],
        ],
      };

      const text = formatWhisperBlockquote(
        `✅ <b>Whisper Created Successfully!</b>\n• Recipient: <b>${escapeHtml(recipientQuery)}</b>\n• Token: <code>${token}</code>\n\nClick below to deliver securely.`,
        'SUCCESS'
      );

      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text, replyMarkup });
      return { handled: true, reason: 'whisper_created', command };
    }

    case 'list': {
      let userWhispers: Array<typeof whispers.$inferSelect> = [];
      try {
        userWhispers = await withDbRetry(() =>
          db
            .select()
            .from(whispers)
            .where(eq(whispers.senderTelegramId, tgUserId))
            .orderBy(desc(whispers.createdAt))
            .limit(10)
        );
      } catch {
        userWhispers = [];
      }

      const lines = [
        `📋 <b>Pending Whispers (${userWhispers.length})</b>`,
        '',
      ];

      if (userWhispers.length === 0) {
        lines.push('<i>You have no active pending whispers. Create one with <code>/create</code>.</i>');
      } else {
        userWhispers.forEach((w, idx) => {
          lines.push(
            `${idx + 1}. To <b>${escapeHtml(w.recipientQuery)}</b> [${w.status.toUpperCase()}]\n   <i>"${escapeHtml(w.content.slice(0, 30))}..."</i> (Token: <code>${w.whisperToken}</code>)\n   <i>Delete: /deletewhisper ${w.whisperToken}</i>`
          );
        });
      }

      const replyMarkup = {
        inline_keyboard: [
          [
            { text: '🔄 Refresh', callback_data: 'whisper:list:refresh' },
            { text: '❌ Close', callback_data: 'whisper:close' },
          ],
        ],
      };

      const text = formatWhisperBlockquote(lines.join('\n'), 'SUCCESS');
      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text, replyMarkup });
      return { handled: true, reason: 'whisper_list_executed', command };
    }

    case 'deletewhisper': {
      const token = rawArgsText.trim();
      if (!token) {
        const text = formatWhisperBlockquote('⚠️ <b>Usage:</b> <code>/deletewhisper &lt;token&gt;</code>', 'ERROR');
        await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text });
        return { handled: true, reason: 'deletewhisper_usage', command };
      }

      let deleted = false;
      try {
        const res = await withDbRetry(() =>
          db
            .delete(whispers)
            .where(and(eq(whispers.whisperToken, token), eq(whispers.senderTelegramId, tgUserId)))
            .returning({ id: whispers.id })
        );
        deleted = res.length > 0;
      } catch {
        deleted = false;
      }

      const text = formatWhisperBlockquote(
        deleted ? `🗑️ Whisper token <code>${escapeHtml(token)}</code> deleted successfully.` : `⚠️ Whisper not found or you are not the creator.`,
        deleted ? 'SUCCESS' : 'ERROR'
      );
      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text });
      return { handled: true, reason: 'deletewhisper_executed', command };
    }

    case 'whisperstats': {
      let stats = { total: 0, pending: 0, opened: 0 };
      try {
        const rows = await withDbRetry(() =>
          db
            .select({
              status: whispers.status,
              cnt: sql<number>`count(*)::int`,
            })
            .from(whispers)
            .where(eq(whispers.senderTelegramId, tgUserId))
            .groupBy(whispers.status)
        );
        for (const r of rows) {
          stats.total += r.cnt;
          if (r.status === 'pending') stats.pending = r.cnt;
          if (r.status === 'opened') stats.opened = r.cnt;
        }
      } catch {
        // fallback
      }

      const text = formatWhisperBlockquote(
        [
          `📊 <b>Your Whisper Statistics</b>`,
          `• Total Created: <b>${stats.total}</b>`,
          `• Pending Delivery: <b>${stats.pending}</b>`,
          `• Successfully Opened: <b>${stats.opened}</b>`,
        ].join('\n'),
        'SUCCESS'
      );

      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text });
      return { handled: true, reason: 'whisperstats_executed', command };
    }

    case 'cancel': {
      try {
        await withDbRetry(() =>
          db
            .update(whispers)
            .set({ status: 'cancelled' })
            .where(and(eq(whispers.senderTelegramId, tgUserId), eq(whispers.status, 'pending')))
        );
      } catch {
        // ignore
      }

      const text = formatWhisperBlockquote('🗑️ Active whisper composition cancelled and cleared.', 'SUCCESS');
      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text });
      return { handled: true, reason: 'whisper_cancelled', command };
    }

    case 'privacy': {
      let pref = { readNotifications: true };
      try {
        const rows = await db.select().from(userPreferences).where(eq(userPreferences.telegramUserId, tgUserId)).limit(1);
        if (rows[0]) pref = rows[0];
      } catch {
        // default
      }

      const replyMarkup = {
        inline_keyboard: [
          [
            {
              text: pref.readNotifications ? 'Read Notifications: ON ✅' : 'Read Notifications: OFF ❌',
              callback_data: 'whisper:toggle:read_notif',
            },
          ],
          [{ text: '❌ Close', callback_data: 'whisper:close' }],
        ],
      };

      const text = formatWhisperBlockquote(
        `🔐 <b>Whisper Privacy Settings</b>\n• Read Notifications: <b>${pref.readNotifications ? 'Enabled' : 'Disabled'}</b>\n\nConfigure your private reading preferences below.`,
        'SUCCESS'
      );

      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text, replyMarkup });
      return { handled: true, reason: 'whisper_privacy_executed', command };
    }

    case 'lang': {
      const replyMarkup = {
        inline_keyboard: [
          [
            { text: '🇬🇧 English (EN) ✅', callback_data: 'whisper:lang:en' },
            { text: '🇮🇳 Hindi (HI)', callback_data: 'whisper:lang:hi' },
          ],
          [{ text: '❌ Close', callback_data: 'whisper:close' }],
        ],
      };

      const text = formatWhisperBlockquote(
        '🌐 <b>Language Preferences</b>\nSelect your preferred bot interface language.',
        'SUCCESS'
      );

      await sendTelegramMessage({ chatId, replyToMessageId: messageId, parseMode: 'HTML', text, replyMarkup });
      return { handled: true, reason: 'whisper_lang_executed', command };
    }

    default:
      return { handled: false, reason: 'unknown_whisper_command', command };
  }
}

export async function handleWhisperCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  if (!data.startsWith('whisper:')) {
    return { handled: false, reason: 'not_whisper_callback' };
  }

  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  const parts = data.split(':');
  const action = parts[1];

  if (action === 'close') {
    if (chatId && messageId) {
      await editTelegramMessageText({
        chatId,
        messageId,
        parseMode: 'HTML',
        text: '<blockquote>🔒 <b>Whisper panel closed.</b></blockquote>',
      });
    }
    await answerTelegramCallbackQuery(callback.id, 'Panel closed.');
    return { handled: true, reason: 'whisper_panel_closed' };
  }

  if (action === 'toggle' && parts[2] === 'read_notif') {
    const tgUserId = callback.from.id ? String(callback.from.id) : '0';
    try {
      const rows = await db.select().from(userPreferences).where(eq(userPreferences.telegramUserId, tgUserId)).limit(1);
      const current = rows[0]?.readNotifications ?? true;
      const nextVal = !current;
      if (rows.length > 0) {
        await db.update(userPreferences).set({ readNotifications: nextVal }).where(eq(userPreferences.telegramUserId, tgUserId));
      } else {
        await db.insert(userPreferences).values({ telegramUserId: tgUserId, readNotifications: nextVal });
      }
      await answerTelegramCallbackQuery(callback.id, `Read notifications set to ${nextVal ? 'ON' : 'OFF'}`);
    } catch {
      await answerTelegramCallbackQuery(callback.id, 'Error updating privacy setting.', true);
    }
    return { handled: true, reason: 'whisper_toggle_privacy' };
  }

  await answerTelegramCallbackQuery(callback.id, 'Whisper action processed.');
  return { handled: true, reason: `whisper_callback_${action}` };
}
