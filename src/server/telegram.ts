import crypto from 'crypto';
import fs from 'fs';
import { getActiveBotContext } from './bot-context.ts';
import { getTelegramMenuCommandsForScope } from './bot-registry.ts';

const TELEGRAM_API_BASE = 'https://api.telegram.org';

interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: {
    retry_after?: number;
    migrate_to_chat_id?: number;
  };
}

export interface TelegramBotInfo {
  id: number;
  is_bot: boolean;
  first_name: string;
  username?: string;
  can_join_groups?: boolean;
  can_read_all_group_messages?: boolean;
}

export interface TelegramWebhookInfo {
  url: string;
  has_custom_certificate: boolean;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
  max_connections?: number;
  allowed_updates?: string[];
}

export interface TelegramChatInfo {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
  description?: string;
}

export interface TelegramChatMember {
  status: 'creator' | 'administrator' | 'member' | 'restricted' | 'left' | 'kicked';
  can_post_messages?: boolean;
  can_pin_messages?: boolean;
  can_delete_messages?: boolean;
  can_restrict_members?: boolean;
  can_send_messages?: boolean;
  user: {
    id: number;
    is_bot: boolean;
    first_name: string;
    username?: string;
  };
}

export interface IntegrationStatus {
  status: 'CONNECTED' | 'PARTIAL' | 'NOT_CONNECTED';
  telegramTokenConfigured: boolean;
  webhookSecretConfigured: boolean;
  botConnected: boolean;
  webhookConnected: boolean;
  expectedWebhookUrl: string | null;
  bot: {
    id: number;
    username: string | null;
    firstName: string;
    canJoinGroups: boolean;
    canReadAllGroupMessages: boolean;
  } | null;
  webhook: {
    url: string;
    pendingUpdateCount: number;
    lastErrorMessage: string | null;
    lastErrorDate: string | null;
    matchesExpectedUrl: boolean;
    allowedUpdates: string[];
  } | null;
  reason: string;
  checkedAt: string;
}

let cachedStatus: { value: IntegrationStatus; expiresAt: number } | null = null;
let cachedBotMe: { value: TelegramBotInfo; expiresAt: number } | null = null;

function getBotToken(): string | null {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.rawToken) {
    return activeCtx.rawToken.trim();
  }
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || token === 'MY_TELEGRAM_BOT_TOKEN') {
    return null;
  }
  return token;
}

export function isBotTokenConfigured(): boolean {
  return Boolean(getBotToken());
}

export function getWebhookSecret(): string | null {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!secret || secret === 'MY_TELEGRAM_WEBHOOK_SECRET') {
    return null;
  }
  return secret;
}

export function getPublicWebsiteUrl(): string | null {
  const candidates = [
    process.env.PUBLIC_WEB_URL?.trim(),
    process.env.SHARED_APP_URL?.trim(),
    process.env.APP_URL?.trim(),
  ];

  for (const candidate of candidates) {
    if (candidate && candidate !== 'MY_APP_URL' && isPublicHttpsUrl(candidate)) {
      return candidate.replace(/\/+$/, '');
    }
  }
  return null;
}

export function getExpectedWebhookUrl(): string | null {
  const appUrl = process.env.APP_URL?.trim();
  if (!appUrl || appUrl === 'MY_APP_URL') {
    return null;
  }
  const normalized = appUrl.replace(/\/+$/, '');
  return `${normalized}/api/telegram/webhook`;
}

export function verifyWebhookSecretHeader(headerValue: string | undefined): boolean {
  const expected = getWebhookSecret();
  if (!expected || !headerValue) {
    return false;
  }
  const a = crypto.createHash('sha256').update(headerValue).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function hashTelegramActorId(telegramUserId: number | string): string {
  const salt = getWebhookSecret() || process.env.SQL_DB_NAME || 'krish-group-ranking-pro';
  return crypto
    .createHmac('sha256', salt)
    .update(String(telegramUserId))
    .digest('hex');
}

function describeFetchError(error: unknown): string {
  if (!(error instanceof Error)) return 'Telegram API request failed.';
  const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause;
  const code = cause?.code;
  const causeMsg = cause?.message;
  if (code) return `${error.message} (${code})`;
  if (causeMsg && causeMsg !== error.message) return `${error.message}: ${causeMsg}`;
  return error.message;
}

export function isExpectedTelegramChatInaccessibleError(
  errorCode?: number,
  description?: string
): boolean {
  if (errorCode !== 400 && errorCode !== 403) return false;
  const desc = (description || '').toLowerCase();
  return (
    desc.includes('chat not found') ||
    desc.includes('bot was kicked') ||
    desc.includes('bot was blocked') ||
    desc.includes('bot is not a member') ||
    desc.includes('user is deactivated') ||
    desc.includes('group chat was deactivated') ||
    desc.includes('group chat was upgraded to a supergroup') ||
    desc.includes('chat_write_forbidden') ||
    desc.includes('not enough rights to send') ||
    desc.includes('have no rights to send') ||
    desc.includes('channel_private') ||
    desc.includes('peer_id_invalid') ||
    desc.includes('chat_admin_required')
  );
}

async function callTelegramApi<T>(
  method: string,
  payload?: Record<string, unknown>
): Promise<TelegramApiResponse<T> & { networkError?: boolean }> {
  const token = getBotToken();
  if (!token) {
    return {
      ok: false,
      description: 'TELEGRAM_BOT_TOKEN is not configured on the server.',
    };
  }

  const isBackgroundPollMethod = method === 'getUpdates' || method === 'getWebhookInfo';
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    try {
      const response = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
        method: payload ? 'POST' : 'GET',
        headers: payload ? { 'Content-Type': 'application/json' } : undefined,
        body: payload ? JSON.stringify(payload) : undefined,
        signal: controller.signal,
      });

      const data = (await response.json()) as TelegramApiResponse<T>;
      if (!data.ok) {
        const errCode = data.error_code ?? response.status;
        const retryAfterSec = data.parameters?.retry_after;
        if (
          errCode === 429 &&
          typeof retryAfterSec === 'number' &&
          retryAfterSec > 0 &&
          retryAfterSec <= 15 &&
          attempt < maxAttempts &&
          !isBackgroundPollMethod
        ) {
          const waitMs = Math.min(16000, Math.ceil((retryAfterSec + 0.5) * 1000));
          console.warn(
            `[Telegram API FloodWait] method=${method} code=429 retry_after=${retryAfterSec}s waiting=${waitMs}ms (attempt ${attempt}/${maxAttempts})`
          );
          clearTimeout(timeout);
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          continue;
        }
        if (method === 'getUpdates' && errCode === 409) {
          console.warn(
            `[Telegram API Conflict] method=getUpdates code=409 description=${data.description ?? 'conflict'}`
          );
        } else if (isExpectedTelegramChatInaccessibleError(errCode, data.description)) {
          console.warn(
            `[Telegram API Chat Unavailable] method=${method} code=${errCode} description=${data.description ?? 'chat unavailable'}`
          );
        } else if (
          method === 'deleteMessage' &&
          /message to delete not found|message can't be deleted|message identifier is not specified|message to delete is too old/i.test(
            data.description || ''
          )
        ) {
          console.warn(
            `[Telegram API Expected Deletion Notice] method=${method} code=${errCode} description=${data.description}`
          );
        } else {
          console.error(
            `[Telegram API Error] method=${method} code=${errCode} description=${data.description ?? 'unknown'}`
          );
        }
      }
      return data;
    } catch (error) {
      if (attempt < maxAttempts) {
        // Retry once after a short pause to absorb stale keep-alive sockets or brief network blips
        await new Promise((resolve) => setTimeout(resolve, 400));
        continue;
      }
      const message = describeFetchError(error);
      if (isBackgroundPollMethod) {
        console.warn(`[Telegram API Transient Network Error] method=${method} message=${message}`);
      } else {
        console.error(`[Telegram API Network Error] method=${method} message=${message}`);
      }
      return { ok: false, description: message, networkError: true };
    } finally {
      clearTimeout(timeout);
    }
  }

  return { ok: false, description: 'Telegram API request failed.', networkError: true };
}

let lastWebhookAbsentCheckAt = 0;

export function invalidateIntegrationStatusCache() {
  cachedStatus = null;
  lastWebhookAbsentCheckAt = 0;
}

export async function getVerifiedBotInfo(forceRefresh = false): Promise<TelegramBotInfo | null> {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.isClone && activeCtx.telegramBotId) {
    return {
      id: Number(activeCtx.telegramBotId),
      is_bot: true,
      first_name: activeCtx.firstName || activeCtx.displayName || 'Clone Bot',
      username: activeCtx.username || undefined,
    };
  }
  if (!forceRefresh && cachedBotMe && Date.now() < cachedBotMe.expiresAt) {
    return cachedBotMe.value;
  }
  const meRes = await callTelegramApi<TelegramBotInfo>('getMe');
  if (!meRes.ok || !meRes.result) {
    return null;
  }
  cachedBotMe = { value: meRes.result, expiresAt: Date.now() + 60_000 };
  return meRes.result;
}

export async function getLiveWebhookInfo(): Promise<TelegramWebhookInfo | null> {
  const res = await callTelegramApi<TelegramWebhookInfo>('getWebhookInfo');
  if (!res.ok || !res.result) return null;
  return res.result;
}

export async function callTelegramMultipartApi<T>(
  method: string,
  formData: FormData
): Promise<TelegramApiResponse<T>> {
  const token = getBotToken();
  if (!token) {
    return {
      ok: false,
      description: 'TELEGRAM_BOT_TOKEN is not configured on the server.',
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);

  try {
    const response = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
      method: 'POST',
      body: formData,
      signal: controller.signal,
    });
    const data = (await response.json()) as TelegramApiResponse<T>;
    if (!data.ok) {
      const errCode = data.error_code ?? response.status;
      if (isExpectedTelegramChatInaccessibleError(errCode, data.description)) {
        console.warn(
          `[Telegram API Chat Unavailable] method=${method} code=${errCode} description=${data.description ?? 'chat unavailable'}`
        );
      } else {
        console.error(
          `[Telegram API Error] method=${method} code=${errCode} description=${data.description ?? 'unknown'}`
        );
      }
    }
    return data;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Telegram multipart request failed.';
    console.error(`[Telegram API Network Error] method=${method} message=${message}`);
    return { ok: false, description: message };
  } finally {
    clearTimeout(timeout);
  }
}

export function isTelegramEntityParseError(
  errorCode: number | undefined,
  description: string | undefined
): boolean {
  if (errorCode !== 400 || !description) return false;
  const lower = description.toLowerCase();
  return (
    lower.includes("can't parse entities") ||
    lower.includes('unsupported start tag') ||
    lower.includes("can't find end of the entity") ||
    lower.includes('unexpected end tag')
  );
}

export async function sendTelegramMessage(params: {
  chatId: number | string;
  text: string;
  parseMode?: 'HTML';
  replyToMessageId?: number;
  disableWebPagePreview?: boolean;
  replyMarkup?: Record<string, unknown>;
}): Promise<
  | { ok: true; messageId: number; migratedToChatId?: number }
  | {
      ok: false;
      error: string;
      errorCode?: number;
      retryAfter?: number;
      chatInaccessible?: boolean;
      migratedToChatId?: number;
    }
> {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture) {
    activeCtx.dryRunCapture.messages.push({ chatId: params.chatId, text: params.text });
    return { ok: true, messageId: 0 };
  }

  let textToSend = params.text;
  if (params.parseMode === 'HTML' && textToSend && !textToSend.trim().startsWith('<blockquote>')) {
    textToSend = `<blockquote>${textToSend}</blockquote>`;
  }

  const payload: Record<string, unknown> = {
    chat_id: params.chatId,
    text: textToSend,
    disable_web_page_preview: params.disableWebPagePreview ?? true,
  };

  if (params.parseMode) {
    payload.parse_mode = params.parseMode;
  }
  if (params.replyToMessageId) {
    payload.reply_to_message_id = params.replyToMessageId;
    payload.allow_sending_without_reply = true;
  }
  if (params.replyMarkup) {
    payload.reply_markup = params.replyMarkup;
  }

  let res = await callTelegramApi<{ message_id: number }>('sendMessage', payload);
  let migratedToChatId: number | undefined;

  // If the group was upgraded to a supergroup, retry once with the new supergroup chat ID
  if (!res.ok && res.parameters?.migrate_to_chat_id) {
    migratedToChatId = res.parameters.migrate_to_chat_id;
    const migratedPayload: Record<string, unknown> = { ...payload, chat_id: migratedToChatId };
    delete migratedPayload.reply_to_message_id;
    res = await callTelegramApi<{ message_id: number }>('sendMessage', migratedPayload);
  }

  if (!res.ok || !res.result) {
    const desc = res.description || 'Telegram sendMessage failed.';
    return {
      ok: false,
      error: desc,
      errorCode: res.error_code,
      retryAfter: res.parameters?.retry_after,
      chatInaccessible: isExpectedTelegramChatInaccessibleError(res.error_code, desc),
      migratedToChatId,
    };
  }

  console.log(
    `[Telegram sendMessage OK] chat_id=${migratedToChatId ?? params.chatId} message_id=${res.result.message_id}`
  );
  return { ok: true, messageId: res.result.message_id, migratedToChatId };
}

export async function sendTelegramMediaMessage(params: {
  chatId: number | string;
  mediaType: 'photo' | 'video' | 'document' | 'audio' | 'voice' | 'animation';
  caption?: string;
  parseMode?: 'HTML';
  replyMarkup?: Record<string, unknown>;
  mediaSource: 'file_id' | 'url' | 'upload';
  mediaRef: string;
  localFilePath?: string;
  filename?: string;
  mimeType?: string;
}): Promise<
  | { ok: true; messageId: number; fileId?: string }
  | { ok: false; error: string; errorCode?: number; retryAfter?: number }
> {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture) {
    activeCtx.dryRunCapture.messages.push({
      chatId: params.chatId,
      text: `[${params.mediaType.toUpperCase()}] ${params.caption || params.mediaRef}`,
    });
    return { ok: true, messageId: 0, fileId: params.mediaRef };
  }

  const method =
    params.mediaType === 'photo'
      ? 'sendPhoto'
      : params.mediaType === 'video'
      ? 'sendVideo'
      : params.mediaType === 'audio'
      ? 'sendAudio'
      : params.mediaType === 'voice'
      ? 'sendVoice'
      : params.mediaType === 'animation'
      ? 'sendAnimation'
      : 'sendDocument';

  const extractFileId = (msg: Record<string, unknown>): string | undefined => {
    if (params.mediaType === 'photo' && Array.isArray(msg.photo) && msg.photo.length > 0) {
      const largest = msg.photo[msg.photo.length - 1] as { file_id?: string };
      return largest?.file_id;
    }
    if (params.mediaType === 'video' && msg.video && typeof msg.video === 'object') {
      return (msg.video as { file_id?: string }).file_id;
    }
    if (params.mediaType === 'audio' && msg.audio && typeof msg.audio === 'object') {
      return (msg.audio as { file_id?: string }).file_id;
    }
    if (params.mediaType === 'voice' && msg.voice && typeof msg.voice === 'object') {
      return (msg.voice as { file_id?: string }).file_id;
    }
    if (params.mediaType === 'animation' && msg.animation && typeof msg.animation === 'object') {
      return (msg.animation as { file_id?: string }).file_id;
    }
    if (params.mediaType === 'document' && msg.document && typeof msg.document === 'object') {
      return (msg.document as { file_id?: string }).file_id;
    }
    return undefined;
  };

  if (params.mediaSource === 'upload' && params.localFilePath) {
    if (!fs.existsSync(params.localFilePath)) {
      return { ok: false, error: 'Uploaded media file no longer exists on server.' };
    }
    const buffer = await fs.promises.readFile(params.localFilePath);
    const blob = new Blob([buffer], { type: params.mimeType || 'application/octet-stream' });
    const form = new FormData();
    form.append('chat_id', String(params.chatId));
    form.append(params.mediaType, blob, params.filename || `broadcast-${params.mediaType}`);
    if (params.caption) {
      form.append('caption', params.caption);
    }
    if (params.parseMode) {
      form.append('parse_mode', params.parseMode);
    }
    if (params.replyMarkup) {
      form.append('reply_markup', JSON.stringify(params.replyMarkup));
    }

    const res = await callTelegramMultipartApi<Record<string, unknown>>(method, form);
    if (!res.ok || !res.result || typeof res.result.message_id !== 'number') {
      return {
        ok: false,
        error: res.description || `Telegram ${method} failed.`,
        errorCode: res.error_code,
        retryAfter: res.parameters?.retry_after,
      };
    }

    return {
      ok: true,
      messageId: res.result.message_id,
      fileId: extractFileId(res.result),
    };
  }

  const payload: Record<string, unknown> = {
    chat_id: params.chatId,
    [params.mediaType]: params.mediaRef,
  };
  if (params.caption) {
    payload.caption = params.caption;
  }
  if (params.parseMode) {
    payload.parse_mode = params.parseMode;
  }
  if (params.replyMarkup) {
    payload.reply_markup = params.replyMarkup;
  }

  const res = await callTelegramApi<Record<string, unknown>>(method, payload);
  if (!res.ok || !res.result || typeof res.result.message_id !== 'number') {
    return {
      ok: false,
      error: res.description || `Telegram ${method} failed.`,
      errorCode: res.error_code,
      retryAfter: res.parameters?.retry_after,
    };
  }

  return {
    ok: true,
    messageId: res.result.message_id,
    fileId: extractFileId(res.result),
  };
}

export async function pinTelegramChatMessage(
  chatId: number | string,
  messageId: number,
  disableNotification = false
): Promise<{ ok: true } | { ok: false; error: string; errorCode?: number }> {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture) {
    return { ok: true };
  }

  const res = await callTelegramApi<boolean>('pinChatMessage', {
    chat_id: chatId,
    message_id: messageId,
    disable_notification: disableNotification,
  });
  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Failed to pin message.',
      errorCode: res.error_code,
    };
  }
  return { ok: true };
}

export async function deleteTelegramMessage(params: {
  chatId: number | string;
  messageId: number;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await callTelegramApi<boolean>('deleteMessage', {
    chat_id: params.chatId,
    message_id: params.messageId,
  });
  if (!res.ok) {
    const desc = res.description || 'Failed to delete message.';
    if (
      /message to delete not found|message can't be deleted|message identifier is not specified|message to delete is too old/i.test(
        desc
      )
    ) {
      return { ok: true };
    }
    return { ok: false, error: desc };
  }
  return { ok: true };
}

export async function getTelegramChatAdministrators(
  chatId: number | string
): Promise<
  | { ok: true; admins: TelegramChatMember[] }
  | { ok: false; error: string; errorCode?: number }
> {
  const res = await callTelegramApi<TelegramChatMember[]>('getChatAdministrators', {
    chat_id: chatId,
  });
  if (!res.ok || !Array.isArray(res.result)) {
    return {
      ok: false,
      error: res.description || 'Unable to fetch chat administrators from Telegram.',
      errorCode: res.error_code,
    };
  }
  return { ok: true, admins: res.result };
}

export interface TelegramChatPermissionsPayload {
  can_send_messages?: boolean;
  can_send_media_messages?: boolean;
  can_send_audios?: boolean;
  can_send_documents?: boolean;
  can_send_photos?: boolean;
  can_send_videos?: boolean;
  can_send_video_notes?: boolean;
  can_send_voice_notes?: boolean;
  can_send_polls?: boolean;
  can_send_other_messages?: boolean;
  can_add_web_page_previews?: boolean;
  can_invite_users?: boolean;
}

export async function approveChatJoinRequest(params: {
  chatId: number | string;
  userId: number | string;
}): Promise<{ ok: true } | { ok: false; error: string; errorCode?: number }> {
  const res = await callTelegramApi<boolean>('approveChatJoinRequest', {
    chat_id: params.chatId,
    user_id: Number(params.userId),
  });
  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Telegram approveChatJoinRequest failed.',
      errorCode: res.error_code,
    };
  }
  return { ok: true };
}

export async function declineChatJoinRequest(params: {
  chatId: number | string;
  userId: number | string;
}): Promise<{ ok: true } | { ok: false; error: string; errorCode?: number }> {
  const res = await callTelegramApi<boolean>('declineChatJoinRequest', {
    chat_id: params.chatId,
    user_id: Number(params.userId),
  });
  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Telegram declineChatJoinRequest failed.',
      errorCode: res.error_code,
    };
  }
  return { ok: true };
}

export async function restrictTelegramChatMember(params: {
  chatId: number | string;
  userId: number | string;
  permissions: TelegramChatPermissionsPayload;
  untilDateUnix?: number;
}): Promise<{ ok: true } | { ok: false; error: string; errorCode?: number }> {
  const payload: Record<string, unknown> = {
    chat_id: params.chatId,
    user_id: Number(params.userId),
    permissions: params.permissions,
  };
  if (params.untilDateUnix && params.untilDateUnix > 0) {
    payload.until_date = params.untilDateUnix;
  }
  const res = await callTelegramApi<boolean>('restrictChatMember', payload);
  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Telegram restrictChatMember failed.',
      errorCode: res.error_code,
    };
  }
  return { ok: true };
}

export async function setTelegramChatPermissions(params: {
  chatId: number | string;
  permissions: TelegramChatPermissionsPayload;
}): Promise<{ ok: true } | { ok: false; error: string; errorCode?: number }> {
  const res = await callTelegramApi<boolean>('setChatPermissions', {
    chat_id: params.chatId,
    permissions: params.permissions,
  });
  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Telegram setChatPermissions failed.',
      errorCode: res.error_code,
    };
  }
  return { ok: true };
}

export async function getTelegramChatMember(
  chatId: number | string,
  userId: number | string
): Promise<
  | { ok: true; member: TelegramChatMember }
  | { ok: false; error: string; errorCode?: number }
> {
  const res = await callTelegramApi<TelegramChatMember>('getChatMember', {
    chat_id: chatId,
    user_id: Number(userId),
  });
  if (!res.ok || !res.result) {
    return {
      ok: false,
      error: res.description || 'Telegram getChatMember failed.',
      errorCode: res.error_code,
    };
  }
  return { ok: true, member: res.result };
}

export async function banTelegramChatMember(params: {
  chatId: number | string;
  userId: number | string;
  untilDateUnix?: number;
  revokeMessages?: boolean;
}): Promise<{ ok: true } | { ok: false; error: string; errorCode?: number }> {
  const payload: Record<string, unknown> = {
    chat_id: params.chatId,
    user_id: Number(params.userId),
  };
  if (params.untilDateUnix && params.untilDateUnix > 0) {
    payload.until_date = params.untilDateUnix;
  }
  if (typeof params.revokeMessages === 'boolean') {
    payload.revoke_messages = params.revokeMessages;
  }
  const res = await callTelegramApi<boolean>('banChatMember', payload);
  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Telegram banChatMember failed.',
      errorCode: res.error_code,
    };
  }
  return { ok: true };
}

export async function unbanTelegramChatMember(params: {
  chatId: number | string;
  userId: number | string;
  onlyIfBanned?: boolean;
}): Promise<{ ok: true } | { ok: false; error: string; errorCode?: number }> {
  const res = await callTelegramApi<boolean>('unbanChatMember', {
    chat_id: params.chatId,
    user_id: Number(params.userId),
    only_if_banned: params.onlyIfBanned ?? true,
  });
  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Telegram unbanChatMember failed.',
      errorCode: res.error_code,
    };
  }
  return { ok: true };
}

export async function promoteTelegramChatMember(params: {
  chatId: number | string;
  userId: number | string;
  promote: boolean;
  fullRights?: boolean;
}): Promise<{ ok: true } | { ok: false; error: string; errorCode?: number }> {
  const rights = params.promote
    ? {
        can_manage_chat: true,
        can_delete_messages: true,
        can_manage_video_chats: true,
        can_restrict_members: true,
        can_promote_members: Boolean(params.fullRights),
        can_change_info: Boolean(params.fullRights),
        can_invite_users: true,
        can_pin_messages: true,
      }
    : {
        can_manage_chat: false,
        can_delete_messages: false,
        can_manage_video_chats: false,
        can_restrict_members: false,
        can_promote_members: false,
        can_change_info: false,
        can_invite_users: false,
        can_pin_messages: false,
      };
  const res = await callTelegramApi<boolean>('promoteChatMember', {
    chat_id: params.chatId,
    user_id: Number(params.userId),
    ...rights,
  });
  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Telegram promoteChatMember failed.',
      errorCode: res.error_code,
    };
  }
  return { ok: true };
}

export async function unpinTelegramChatMessage(
  chatId: number | string,
  messageId?: number
): Promise<{ ok: true } | { ok: false; error: string; errorCode?: number }> {
  const payload: Record<string, unknown> = { chat_id: chatId };
  if (typeof messageId === 'number' && messageId > 0) {
    payload.message_id = messageId;
  }
  const res = await callTelegramApi<boolean>('unpinChatMessage', payload);
  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Failed to unpin message.',
      errorCode: res.error_code,
    };
  }
  return { ok: true };
}

export async function unpinAllTelegramChatMessages(
  chatId: number | string
): Promise<{ ok: true } | { ok: false; error: string; errorCode?: number }> {
  const res = await callTelegramApi<boolean>('unpinAllChatMessages', { chat_id: chatId });
  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Failed to unpin all messages.',
      errorCode: res.error_code,
    };
  }
  return { ok: true };
}

export async function deleteTelegramMessagesBatch(params: {
  chatId: number | string;
  messageIds: number[];
}): Promise<{ ok: true; deletedCount: number } | { ok: false; error: string }> {
  const uniqueIds = Array.from(
    new Set(params.messageIds.filter((id) => Number.isInteger(id) && id > 0))
  ).slice(0, 100);
  if (uniqueIds.length === 0) {
    return { ok: true, deletedCount: 0 };
  }
  const batchRes = await callTelegramApi<boolean>('deleteMessages', {
    chat_id: params.chatId,
    message_ids: uniqueIds,
  });
  if (batchRes.ok) {
    return { ok: true, deletedCount: uniqueIds.length };
  }
  // Fallback to individual deletes if deleteMessages fails due to partial un-deletable messages
  let deletedCount = 0;
  let lastError = batchRes.description || 'Failed to delete messages.';
  for (const id of uniqueIds) {
    const single = await deleteTelegramMessage({ chatId: params.chatId, messageId: id });
    if (single.ok) {
      deletedCount += 1;
    } else {
      lastError = single.error;
    }
  }
  if (deletedCount > 0) {
    return { ok: true, deletedCount };
  }
  return { ok: false, error: lastError };
}

export async function answerTelegramCallbackQuery(
  callbackQueryId: string,
  text?: string,
  showAlert = false
): Promise<boolean> {
  const res = await callTelegramApi<boolean>('answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    text,
    show_alert: showAlert,
  });
  return Boolean(res.ok);
}

export async function editTelegramMessageText(params: {
  chatId: number | string;
  messageId: number;
  text: string;
  parseMode?: 'HTML';
  replyMarkup?: Record<string, unknown>;
}): Promise<boolean> {
  let textToSend = params.text;
  if (params.parseMode === 'HTML' && textToSend && !textToSend.trim().startsWith('<blockquote>')) {
    textToSend = `<blockquote>${textToSend}</blockquote>`;
  }

  const payload: Record<string, unknown> = {
    chat_id: params.chatId,
    message_id: params.messageId,
    text: textToSend,
    disable_web_page_preview: true,
  };
  if (params.parseMode) payload.parse_mode = params.parseMode;
  if (params.replyMarkup) payload.reply_markup = params.replyMarkup;
  const res = await callTelegramApi<Record<string, unknown>>('editMessageText', payload);
  if (!res.ok && res.description && /message is not modified/i.test(res.description)) {
    return true;
  }
  return Boolean(res.ok);
}

export async function sendTelegramDocumentBuffer(params: {
  chatId: number | string;
  filename: string;
  mimeType: string;
  content: Buffer | string;
  caption?: string;
  parseMode?: 'HTML';
  replyToMessageId?: number;
}): Promise<{ ok: true; messageId: number } | { ok: false; error: string; errorCode?: number }> {
  const bytes =
    typeof params.content === 'string'
      ? new TextEncoder().encode(params.content)
      : new Uint8Array(params.content.buffer, params.content.byteOffset, params.content.byteLength).slice();
  const blob = new Blob([bytes], { type: params.mimeType });
  const form = new FormData();
  form.append('chat_id', String(params.chatId));
  form.append('document', blob, params.filename);
  if (params.caption) form.append('caption', params.caption.slice(0, 1024));
  if (params.parseMode) form.append('parse_mode', params.parseMode);
  if (params.replyToMessageId) {
    form.append('reply_to_message_id', String(params.replyToMessageId));
    form.append('allow_sending_without_reply', 'true');
  }

  const res = await callTelegramMultipartApi<{ message_id?: number }>('sendDocument', form);
  if (!res.ok || !res.result || typeof res.result.message_id !== 'number') {
    return {
      ok: false,
      error: res.description || 'Telegram sendDocument failed.',
      errorCode: res.error_code,
    };
  }
  return { ok: true, messageId: res.result.message_id };
}

export async function isTelegramChatAdministrator(
  chatId: number | string,
  userId: number | string
): Promise<{ isAdmin: boolean; status: string; error?: string; chatInaccessible?: boolean }> {
  const res = await callTelegramApi<TelegramChatMember>('getChatMember', {
    chat_id: chatId,
    user_id: Number(userId),
  });
  if (!res.ok || !res.result) {
    const desc = res.description || 'Unable to verify group administrator status.';
    return {
      isAdmin: false,
      status: 'unknown',
      error: desc,
      chatInaccessible: isExpectedTelegramChatInaccessibleError(res.error_code, desc),
    };
  }
  const status = res.result.status;
  return {
    isAdmin: status === 'creator' || status === 'administrator',
    status,
  };
}

export async function leaveTelegramChat(
  chatId: number | string
): Promise<{ ok: boolean; error?: string; errorCode?: number }> {
  const res = await callTelegramApi<boolean>('leaveChat', { chat_id: chatId });
  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Telegram leaveChat failed.',
      errorCode: res.error_code,
    };
  }
  return { ok: true };
}

export interface CommandMenuSyncReport {
  ok: boolean;
  defaultCount: number;
  privateUserCount: number;
  groupCount: number;
  groupAdminCount: number;
  adminChatMenusSynced: number;
  errors: string[];
}

export async function syncTelegramBotCommandsDetailed(
  adminTelegramIds: string[] = []
): Promise<CommandMenuSyncReport> {
  const userCommands = getTelegramMenuCommandsForScope('user');
  const groupCommands = getTelegramMenuCommandsForScope('group');
  const groupAdminCommands = getTelegramMenuCommandsForScope('group_admin');
  const adminCommands = getTelegramMenuCommandsForScope('admin');

  const errors: string[] = [];

  // 1. Default & Private Chats (Normal Users — NEVER exposes private admin commands)
  const defaultRes = await callTelegramApi<boolean>('setMyCommands', {
    commands: userCommands,
    scope: { type: 'default' },
  });
  if (!defaultRes.ok) {
    errors.push(`default scope: ${defaultRes.description || 'failed'}`);
  }

  const privateRes = await callTelegramApi<boolean>('setMyCommands', {
    commands: userCommands,
    scope: { type: 'all_private_chats' },
  });
  if (!privateRes.ok) {
    errors.push(`all_private_chats scope: ${privateRes.description || 'failed'}`);
  }

  // 2. Group Chats (Group members — public group commands only)
  const groupRes = await callTelegramApi<boolean>('setMyCommands', {
    commands: groupCommands,
    scope: { type: 'all_group_chats' },
  });
  if (!groupRes.ok) {
    errors.push(`all_group_chats scope: ${groupRes.description || 'failed'}`);
  }

  // 3. Group Chat Administrators (Adds group moderation & sync commands)
  const groupAdminRes = await callTelegramApi<boolean>('setMyCommands', {
    commands: groupAdminCommands,
    scope: { type: 'all_chat_administrators' },
  });
  if (!groupAdminRes.ok) {
    errors.push(`all_chat_administrators scope: ${groupAdminRes.description || 'failed'}`);
  }

  // 4. Verified Platform Administrators (Dedicated private chat scope per admin ID)
  let adminChatMenusSynced = 0;
  const uniqueAdminIds = Array.from(
    new Set(adminTelegramIds.map((id) => id.trim()).filter((id) => /^\d+$/.test(id)))
  );

  for (const adminId of uniqueAdminIds) {
    const adminRes = await callTelegramApi<boolean>('setMyCommands', {
      commands: adminCommands,
      scope: { type: 'chat', chat_id: Number(adminId) },
    });
    if (adminRes.ok) {
      adminChatMenusSynced += 1;
    } else {
      // Telegram returns 400 if an admin hasn't started a DM with the bot yet; record honestly
      errors.push(`admin chat ${adminId}: ${adminRes.description || 'failed'}`);
    }
  }

  const coreOk = Boolean(defaultRes.ok && privateRes.ok && groupRes.ok && groupAdminRes.ok);
  if (coreOk) {
    console.log(
      `[Telegram Bot] Registered scoped bot command menus via setMyCommands (user=${userCommands.length}, group=${groupCommands.length}, group_admin=${groupAdminCommands.length}, platform_admins=${adminChatMenusSynced}/${uniqueAdminIds.length}).`
    );
  }

  return {
    ok: coreOk,
    defaultCount: defaultRes.ok ? userCommands.length : 0,
    privateUserCount: privateRes.ok ? userCommands.length : 0,
    groupCount: groupRes.ok ? groupCommands.length : 0,
    groupAdminCount: groupAdminRes.ok ? groupAdminCommands.length : 0,
    adminChatMenusSynced,
    errors,
  };
}

export async function syncTelegramBotCommands(adminTelegramIds: string[] = []): Promise<boolean> {
  const report = await syncTelegramBotCommandsDetailed(adminTelegramIds);
  return report.ok;
}

export async function getRegisteredTelegramCommands(
  scope?: Record<string, unknown>
): Promise<Array<{ command: string; description: string }>> {
  const res = await callTelegramApi<Array<{ command: string; description: string }>>(
    'getMyCommands',
    scope ? { scope } : undefined
  );
  if (!res.ok || !Array.isArray(res.result)) return [];
  return res.result;
}

export async function getIntegrationStatus(forceRefresh = false): Promise<IntegrationStatus> {
  if (!forceRefresh && cachedStatus && Date.now() < cachedStatus.expiresAt) {
    return cachedStatus.value;
  }

  const telegramTokenConfigured = Boolean(getBotToken());
  const webhookSecretConfigured = Boolean(getWebhookSecret());
  const expectedWebhookUrl = getExpectedWebhookUrl();
  const checkedAt = new Date().toISOString();

  if (!telegramTokenConfigured) {
    const status: IntegrationStatus = {
      status: 'NOT_CONNECTED',
      telegramTokenConfigured: false,
      webhookSecretConfigured,
      botConnected: false,
      webhookConnected: false,
      expectedWebhookUrl,
      bot: null,
      webhook: null,
      reason:
        'TELEGRAM_BOT_TOKEN is not configured in server secrets. Add your @BotFather token and TELEGRAM_WEBHOOK_SECRET on the server to connect real Telegram groups.',
      checkedAt,
    };
    cachedStatus = { value: status, expiresAt: Date.now() + 15000 };
    return status;
  }

  const [meRes, webhookRes] = await Promise.all([
    callTelegramApi<TelegramBotInfo>('getMe'),
    callTelegramApi<TelegramWebhookInfo>('getWebhookInfo'),
  ]);

  if (!meRes.ok || !meRes.result) {
    const status: IntegrationStatus = {
      status: 'NOT_CONNECTED',
      telegramTokenConfigured: true,
      webhookSecretConfigured,
      botConnected: false,
      webhookConnected: false,
      expectedWebhookUrl,
      bot: null,
      webhook: null,
      reason: `Telegram Bot API rejected the configured token: ${meRes.description || 'Unknown error'}`,
      checkedAt,
    };
    cachedStatus = { value: status, expiresAt: Date.now() + 15000 };
    return status;
  }

  cachedBotMe = { value: meRes.result, expiresAt: Date.now() + 60_000 };

  const bot = {
    id: meRes.result.id,
    username: meRes.result.username || null,
    firstName: meRes.result.first_name,
    canJoinGroups: Boolean(meRes.result.can_join_groups),
    canReadAllGroupMessages: Boolean(meRes.result.can_read_all_group_messages),
  };

  const webhookUrl = webhookRes.ok && webhookRes.result ? webhookRes.result.url || '' : '';
  const matchesExpectedUrl = Boolean(
    webhookUrl && expectedWebhookUrl && webhookUrl === expectedWebhookUrl
  );

  const webhook =
    webhookRes.ok && webhookRes.result
      ? {
          url: webhookUrl,
          pendingUpdateCount: webhookRes.result.pending_update_count || 0,
          lastErrorMessage: webhookRes.result.last_error_message || null,
          lastErrorDate: webhookRes.result.last_error_date
            ? new Date(webhookRes.result.last_error_date * 1000).toISOString()
            : null,
          matchesExpectedUrl,
          allowedUpdates: webhookRes.result.allowed_updates || [],
        }
      : null;

  const hasWebhookDeliveryError = Boolean(webhook?.lastErrorMessage);
  const webhookConnected = Boolean(
    webhookUrl && webhookSecretConfigured && !hasWebhookDeliveryError
  );

  let overallStatus: 'CONNECTED' | 'PARTIAL' | 'NOT_CONNECTED' = 'PARTIAL';
  let reason = '';

  if (webhookUrl && hasWebhookDeliveryError) {
    overallStatus = 'PARTIAL';
    reason = `Telegram webhook is registered, but Telegram delivery is failing (${webhook!.lastErrorMessage}). Updates cannot be delivered until the webhook points to a publicly reachable HTTPS endpoint or is cleared for safe polling.`;
  } else if (webhookConnected && (!expectedWebhookUrl || matchesExpectedUrl)) {
    overallStatus = 'CONNECTED';
    reason = `Authorized bot @${bot.username || bot.firstName} is connected and receiving verified webhook updates.`;
  } else if (!webhookSecretConfigured) {
    overallStatus = 'PARTIAL';
    reason =
      'Bot token verified via Telegram API, but TELEGRAM_WEBHOOK_SECRET is missing. Set TELEGRAM_WEBHOOK_SECRET and register the webhook to start collecting verified events.';
  } else if (!webhookUrl) {
    overallStatus = 'PARTIAL';
    reason =
      'Bot token verified via Telegram API. No external HTTPS webhook URL is registered; conflict-safe polling is active for live bot commands and group events. Register a public HTTPS webhook URL for production deployment.';
  } else {
    overallStatus = 'PARTIAL';
    reason =
      'Bot token verified, but Telegram webhook URL points to a different endpoint than this deployment URL.';
  }

  const result: IntegrationStatus = {
    status: overallStatus,
    telegramTokenConfigured: true,
    webhookSecretConfigured,
    botConnected: true,
    webhookConnected,
    expectedWebhookUrl,
    bot,
    webhook,
    reason,
    checkedAt,
  };

  cachedStatus = { value: result, expiresAt: Date.now() + 20000 };
  return result;
}

export async function verifyAndFetchTelegramGroup(chatIdentifier: string): Promise<
  | {
      ok: true;
      group: {
        telegramChatId: string;
        title: string;
        username: string | null;
        chatType: 'group' | 'supergroup';
        description: string | null;
        memberCount: number;
        botStatus: string;
        canPinMessages: boolean;
        canDeleteMessages: boolean;
        canRestrictMembers: boolean;
      };
    }
  | {
      ok: false;
      error: string;
    }
> {
  const token = getBotToken();
  if (!token) {
    return {
      ok: false,
      error:
        'Telegram integration is NOT CONNECTED. Set TELEGRAM_BOT_TOKEN on the server before registering groups.',
    };
  }

  const trimmed = String(chatIdentifier ?? '').trim();
  const normalizedId = /^-?\d+$/.test(trimmed)
    ? trimmed
    : trimmed.startsWith('@')
    ? trimmed
    : `@${trimmed}`;

  const meRes = await callTelegramApi<TelegramBotInfo>('getMe');
  if (!meRes.ok || !meRes.result) {
    return {
      ok: false,
      error: `Unable to authenticate bot with Telegram API: ${meRes.description || 'Invalid token'}`,
    };
  }

  const chatRes = await callTelegramApi<TelegramChatInfo>('getChat', {
    chat_id: normalizedId,
  });

  if (!chatRes.ok || !chatRes.result) {
    return {
      ok: false,
      error: `Telegram could not locate or access this group (${chatRes.description || 'chat not found'}). Ensure the authorized bot @${meRes.result.username || meRes.result.first_name} has been added to the group first.`,
    };
  }

  const chat = chatRes.result;
  if (chat.type !== 'group' && chat.type !== 'supergroup') {
    return {
      ok: false,
      error: `Only Telegram groups and supergroups are eligible for ranking (detected type: "${chat.type}").`,
    };
  }

  const memberRes = await callTelegramApi<TelegramChatMember>('getChatMember', {
    chat_id: chat.id,
    user_id: meRes.result.id,
  });

  if (!memberRes.ok || !memberRes.result) {
    return {
      ok: false,
      error: `Could not verify bot membership in "${chat.title || chat.id}": ${memberRes.description || 'permission denied'}.`,
    };
  }

  const botStatus = memberRes.result.status;
  if (botStatus !== 'administrator' && botStatus !== 'member' && botStatus !== 'creator') {
    return {
      ok: false,
      error: `Authorized bot is not an active member of this group (status: "${botStatus}"). Add the bot to the group before registering.`,
    };
  }

  const countRes = await callTelegramApi<number>('getChatMemberCount', {
    chat_id: chat.id,
  });
  const memberCount = countRes.ok && typeof countRes.result === 'number' ? countRes.result : 0;

  const isCreator = botStatus === 'creator';
  const isAdmin = botStatus === 'administrator';

  return {
    ok: true,
    group: {
      telegramChatId: String(chat.id),
      title: chat.title || `Group ${chat.id}`,
      username: chat.username || null,
      chatType: chat.type,
      description: chat.description || null,
      memberCount,
      botStatus,
      canPinMessages: isCreator || (isAdmin && memberRes.result.can_pin_messages === true),
      canDeleteMessages: isCreator || (isAdmin && memberRes.result.can_delete_messages === true),
      canRestrictMembers: isCreator || (isAdmin && memberRes.result.can_restrict_members === true),
    },
  };
}

export async function fetchPendingTelegramUpdates(offset?: number): Promise<
  | { ok: true; updates: Array<Record<string, unknown>> }
  | {
      ok: false;
      error: string;
      conflict?: boolean;
      conflictType?: 'webhook_active' | 'other_poller';
      transientNetworkError?: boolean;
    }
> {
  const token = getBotToken();
  if (!token) {
    return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not configured on the server.' };
  }

  // Periodically check webhook state (every 60s) to prevent polling/webhook 409 conflicts
  // without doubling outbound requests on every poll tick.
  if (Date.now() - lastWebhookAbsentCheckAt > 60_000) {
    const webhookRes = await callTelegramApi<TelegramWebhookInfo>('getWebhookInfo');
    if (webhookRes.networkError) {
      return {
        ok: false,
        transientNetworkError: true,
        error: webhookRes.description || 'Network error reaching Telegram Bot API.',
      };
    }
    if (webhookRes.ok) {
      if (webhookRes.result?.url) {
        return {
          ok: false,
          conflict: true,
          conflictType: 'webhook_active',
          error: `A Telegram webhook is already active (${webhookRes.result.url}). Updates are delivered directly via webhook.`,
        };
      }
      lastWebhookAbsentCheckAt = Date.now();
    }
  }

  const payload: Record<string, unknown> = {
    limit: 100,
    timeout: 0,
    allowed_updates: [
      'message',
      'edited_message',
      'callback_query',
      'pre_checkout_query',
      'chat_member',
      'my_chat_member',
    ],
  };
  if (typeof offset === 'number' && Number.isInteger(offset) && offset > 0) {
    payload.offset = offset;
  }

  const res = await callTelegramApi<Array<Record<string, unknown>>>('getUpdates', payload);
  cachedStatus = null;

  if (!res.ok || !Array.isArray(res.result)) {
    if (res.networkError) {
      return {
        ok: false,
        transientNetworkError: true,
        error: res.description || 'Temporary network failure reaching Telegram Bot API.',
      };
    }
    const isConflict = res.error_code === 409;
    const isWebhookConflict =
      isConflict && Boolean(res.description && /webhook is active/i.test(res.description));
    if (isWebhookConflict) {
      lastWebhookAbsentCheckAt = 0;
    }
    return {
      ok: false,
      conflict: isConflict,
      conflictType: isWebhookConflict
        ? 'webhook_active'
        : isConflict
          ? 'other_poller'
          : undefined,
      error: res.description || 'Failed to fetch pending updates from Telegram Bot API.',
    };
  }

  return { ok: true, updates: res.result };
}

export async function acknowledgeTelegramUpdates(nextOffset: number): Promise<boolean> {
  if (!Number.isInteger(nextOffset) || nextOffset <= 0) return false;
  const res = await callTelegramApi<Array<Record<string, unknown>>>('getUpdates', {
    offset: nextOffset,
    limit: 1,
    timeout: 0,
  });
  invalidateIntegrationStatusCache();
  return Boolean(res.ok);
}

export function isPublicHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isPrivateDevPreviewUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.toLowerCase().startsWith('ais-dev-');
  } catch {
    return false;
  }
}

export async function deleteTelegramWebhook(dropPendingUpdates = false): Promise<{
  ok: boolean;
  error?: string;
}> {
  const token = getBotToken();
  if (!token) {
    return {
      ok: false,
      error: 'TELEGRAM_BOT_TOKEN is not configured on the server.',
    };
  }

  const res = await callTelegramApi<boolean>('deleteWebhook', {
    drop_pending_updates: dropPendingUpdates,
  });
  invalidateIntegrationStatusCache();

  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Telegram deleteWebhook failed.',
    };
  }

  console.log(
    `[Telegram Bot] Deleted webhook (drop_pending_updates=${dropPendingUpdates}).`
  );
  return { ok: true };
}

export async function registerTelegramWebhook(customUrl?: string): Promise<{
  ok: boolean;
  webhookUrl?: string;
  error?: string;
}> {
  const token = getBotToken();
  if (!token) {
    return {
      ok: false,
      error: 'TELEGRAM_BOT_TOKEN is not configured on the server.',
    };
  }

  const secret = getWebhookSecret();
  if (!secret) {
    return {
      ok: false,
      error: 'TELEGRAM_WEBHOOK_SECRET must be configured on the server before registering a webhook.',
    };
  }

  const webhookUrl = customUrl?.trim() || getExpectedWebhookUrl();
  if (!webhookUrl || !isPublicHttpsUrl(webhookUrl)) {
    return {
      ok: false,
      error: 'A valid public HTTPS webhook URL is required by Telegram Bot API.',
    };
  }

  if (isPrivateDevPreviewUrl(webhookUrl)) {
    return {
      ok: false,
      error:
        'This private dev preview URL requires interactive login and returns HTTP 302 to Telegram servers. Deploy to a public HTTPS URL (without auth redirect) and enter that URL to register a production webhook.',
    };
  }

  const res = await callTelegramApi<boolean>('setWebhook', {
    url: webhookUrl,
    secret_token: secret,
    allowed_updates: [
      'message',
      'edited_message',
      'callback_query',
      'pre_checkout_query',
      'chat_member',
      'my_chat_member',
    ],
    drop_pending_updates: false,
  });

  invalidateIntegrationStatusCache();

  if (!res.ok) {
    return {
      ok: false,
      error: res.description || 'Telegram setWebhook failed.',
    };
  }

  return { ok: true, webhookUrl };
}

export async function verifyAndFetchTelegramChannel(chatIdentifier: string): Promise<
  | {
      ok: true;
      channel: {
        telegramChatId: string;
        title: string;
        username: string | null;
        description: string | null;
        memberCount: number;
        botStatus: string;
        canPostMessages: boolean;
        canPinMessages: boolean;
      };
    }
  | {
      ok: false;
      error: string;
    }
> {
  const token = getBotToken();
  if (!token) {
    return {
      ok: false,
      error: 'Telegram integration is NOT CONNECTED. Set TELEGRAM_BOT_TOKEN on the server first.',
    };
  }

  const trimmed = String(chatIdentifier ?? '').trim();
  const normalizedId = /^-?\d+$/.test(trimmed)
    ? trimmed
    : trimmed.startsWith('@')
    ? trimmed
    : `@${trimmed}`;

  const meRes = await callTelegramApi<TelegramBotInfo>('getMe');
  if (!meRes.ok || !meRes.result) {
    return {
      ok: false,
      error: `Unable to authenticate bot with Telegram API: ${meRes.description || 'Invalid token'}`,
    };
  }

  const chatRes = await callTelegramApi<TelegramChatInfo>('getChat', {
    chat_id: normalizedId,
  });
  if (!chatRes.ok || !chatRes.result) {
    return {
      ok: false,
      error: `Telegram could not access channel "${trimmed}" (${chatRes.description || 'chat not found'}). Add @${meRes.result.username || 'bot'} as a channel administrator first.`,
    };
  }

  const chat = chatRes.result;
  if (chat.type !== 'channel') {
    return {
      ok: false,
      error: `Chat "${chat.title || normalizedId}" has type "${chat.type}". Only Telegram channels may be registered as channels.`,
    };
  }

  const memberRes = await callTelegramApi<TelegramChatMember>('getChatMember', {
    chat_id: chat.id,
    user_id: meRes.result.id,
  });
  if (!memberRes.ok || !memberRes.result) {
    return {
      ok: false,
      error: `Unable to verify bot admin permissions in channel (${memberRes.description || 'access denied'}).`,
    };
  }

  const botStatus = memberRes.result.status;
  const canPostMessages =
    botStatus === 'creator' ||
    (botStatus === 'administrator' && memberRes.result.can_post_messages === true);
  const canPinMessages =
    botStatus === 'creator' ||
    (botStatus === 'administrator' && memberRes.result.can_pin_messages === true);

  if (!canPostMessages) {
    return {
      ok: false,
      error: `Bot @${meRes.result.username || 'bot'} must be a channel administrator with "Post Messages" permission (current status: ${botStatus}, can_post_messages: ${String(memberRes.result.can_post_messages ?? false)}).`,
    };
  }

  const countRes = await callTelegramApi<number>('getChatMemberCount', {
    chat_id: chat.id,
  });
  const memberCount = countRes.ok && typeof countRes.result === 'number' ? countRes.result : 0;

  return {
    ok: true,
    channel: {
      telegramChatId: String(chat.id),
      title: chat.title || `Channel ${chat.id}`,
      username: chat.username || null,
      description: chat.description || null,
      memberCount,
      botStatus,
      canPostMessages,
      canPinMessages,
    },
  };
}

export async function checkBotDestinationPermissions(
  telegramChatId: string,
  expectedType: 'group' | 'channel'
): Promise<{
  ok: boolean;
  canSend: boolean;
  canPin: boolean;
  botStatus: string;
  chatType?: string;
  title?: string;
  error?: string;
  errorCode?: number;
}> {
  const me = await getVerifiedBotInfo();
  if (!me) {
    return {
      ok: false,
      canSend: false,
      canPin: false,
      botStatus: 'unknown',
      error: 'Bot token is not verified.',
    };
  }

  const chatRes = await callTelegramApi<TelegramChatInfo>('getChat', {
    chat_id: telegramChatId,
  });
  if (!chatRes.ok || !chatRes.result) {
    return {
      ok: false,
      canSend: false,
      canPin: false,
      botStatus: 'inaccessible',
      error: chatRes.description || 'Destination chat is inaccessible or bot was removed.',
      errorCode: chatRes.error_code,
    };
  }

  const chat = chatRes.result;
  // Security: NEVER send broadcasts to private user chats
  if (chat.type === 'private') {
    return {
      ok: false,
      canSend: false,
      canPin: false,
      botStatus: 'rejected',
      chatType: 'private',
      error: 'Unsolicited private messages are strictly forbidden in broadcasts.',
    };
  }

  if (expectedType === 'group' && chat.type !== 'group' && chat.type !== 'supergroup') {
    return {
      ok: false,
      canSend: false,
      canPin: false,
      botStatus: 'mismatch',
      chatType: chat.type,
      title: chat.title,
      error: `Expected a Telegram group/supergroup, found "${chat.type}".`,
    };
  }
  if (expectedType === 'channel' && chat.type !== 'channel') {
    return {
      ok: false,
      canSend: false,
      canPin: false,
      botStatus: 'mismatch',
      chatType: chat.type,
      title: chat.title,
      error: `Expected a Telegram channel, found "${chat.type}".`,
    };
  }

  const memberRes = await callTelegramApi<TelegramChatMember>('getChatMember', {
    chat_id: telegramChatId,
    user_id: me.id,
  });
  if (!memberRes.ok || !memberRes.result) {
    return {
      ok: false,
      canSend: false,
      canPin: false,
      botStatus: 'unknown',
      chatType: chat.type,
      title: chat.title,
      error: memberRes.description || 'Unable to check bot permissions in destination.',
      errorCode: memberRes.error_code,
    };
  }

  const m = memberRes.result;
  if (m.status === 'left' || m.status === 'kicked') {
    return {
      ok: false,
      canSend: false,
      canPin: false,
      botStatus: m.status,
      chatType: chat.type,
      title: chat.title,
      error: `Bot was removed from destination (status: ${m.status}).`,
    };
  }

  if (expectedType === 'channel') {
    const canPost =
      m.status === 'creator' || (m.status === 'administrator' && m.can_post_messages === true);
    const canPin =
      m.status === 'creator' || (m.status === 'administrator' && m.can_pin_messages === true);
    if (!canPost) {
      return {
        ok: false,
        canSend: false,
        canPin,
        botStatus: m.status,
        chatType: chat.type,
        title: chat.title,
        error: 'Bot lacks can_post_messages permission in this channel.',
      };
    }
    return {
      ok: true,
      canSend: true,
      canPin,
      botStatus: m.status,
      chatType: chat.type,
      title: chat.title,
    };
  }

  // Group / supergroup
  const canSend =
    m.status === 'creator' ||
    m.status === 'administrator' ||
    m.status === 'member' ||
    (m.status === 'restricted' && m.can_send_messages !== false);
  const canPin =
    m.status === 'creator' ||
    (m.status === 'administrator' && m.can_pin_messages === true);

  if (!canSend) {
    return {
      ok: false,
      canSend: false,
      canPin,
      botStatus: m.status,
      chatType: chat.type,
      title: chat.title,
      error: `Bot is restricted from sending messages in this group (status: ${m.status}).`,
    };
  }

  return {
    ok: true,
    canSend: true,
    canPin,
    botStatus: m.status,
    chatType: chat.type,
    title: chat.title,
  };
}

export async function sendTelegramChatAction(params: {
  chatId: string | number;
  action?:
    | 'typing'
    | 'upload_photo'
    | 'record_video'
    | 'upload_video'
    | 'record_voice'
    | 'upload_voice'
    | 'upload_document'
    | 'choose_sticker'
    | 'find_location';
}): Promise<boolean> {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture) {
    return true;
  }

  const res = await callTelegramApi<boolean>('sendChatAction', {
    chat_id: params.chatId,
    action: params.action ?? 'typing',
  });
  return Boolean(res.ok);
}

// ============================================================
// Media, Sticker Kang & Telegram Stars (XTR) Bot API Helpers
// ============================================================

export interface TelegramStickerObject {
  file_id: string;
  file_unique_id: string;
  type?: string;
  width?: number;
  height?: number;
  is_animated?: boolean;
  is_video?: boolean;
  emoji?: string;
  set_name?: string;
}

export interface TelegramStickerSet {
  name: string;
  title: string;
  sticker_type: string;
  stickers: TelegramStickerObject[];
}

export async function downloadTelegramFileBuffer(
  fileId: string,
  maxBytes = 25 * 1024 * 1024
): Promise<{ ok: true; buffer: Buffer; filePath: string } | { ok: false; error: string }> {
  const token = getBotToken();
  if (!token) return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not configured.' };
  const fileMeta = await callTelegramApi<{ file_id: string; file_path?: string; file_size?: number }>(
    'getFile',
    { file_id: fileId }
  );
  if (!fileMeta.ok || !fileMeta.result?.file_path) {
    return { ok: false, error: fileMeta.description || 'Unable to locate file on Telegram servers.' };
  }
  if (fileMeta.result.file_size && fileMeta.result.file_size > maxBytes) {
    return {
      ok: false,
      error: `Telegram file size (${Math.round(fileMeta.result.file_size / (1024 * 1024))} MB) exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
    };
  }
  const url = `${TELEGRAM_API_BASE}/file/bot${token}/${fileMeta.result.file_path}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) {
      return { ok: false, error: `Telegram file download failed (HTTP ${resp.status}).` };
    }
    const arr = await resp.arrayBuffer();
    if (arr.byteLength > maxBytes) {
      return { ok: false, error: 'Downloaded file exceeds server memory cap.' };
    }
    return { ok: true, buffer: Buffer.from(arr), filePath: fileMeta.result.file_path };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Telegram file download failed.',
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function sendTelegramAudio(params: {
  chatId: number | string;
  audioUrlOrFileId?: string;
  audioBuffer?: Buffer;
  filename?: string;
  mimeType?: string;
  caption?: string;
  title?: string;
  performer?: string;
  duration?: number;
  replyToMessageId?: number;
  replyMarkup?: Record<string, unknown>;
}): Promise<{ ok: true; messageId: number; fileId?: string } | { ok: false; error: string }> {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture) {
    return { ok: true, messageId: 0 };
  }

  if (params.audioBuffer) {
    const fd = new FormData();
    fd.append('chat_id', String(params.chatId));
    const blob = new Blob([new Uint8Array(params.audioBuffer)], {
      type: params.mimeType || 'audio/mpeg',
    });
    fd.append('audio', blob, params.filename || 'track.mp3');
    if (params.caption) {
      fd.append('caption', params.caption.slice(0, 1024));
      fd.append('parse_mode', 'HTML');
    }
    if (params.title) fd.append('title', params.title.slice(0, 64));
    if (params.performer) fd.append('performer', params.performer.slice(0, 64));
    if (params.duration && params.duration > 0) fd.append('duration', String(params.duration));
    if (params.replyToMessageId) fd.append('reply_to_message_id', String(params.replyToMessageId));
    if (params.replyMarkup) fd.append('reply_markup', JSON.stringify(params.replyMarkup));

    const res = await callTelegramMultipartApi<{
      message_id: number;
      audio?: { file_id: string };
    }>('sendAudio', fd);
    if (!res.ok || !res.result) {
      return { ok: false, error: res.description || 'sendAudio upload failed.' };
    }
    return { ok: true, messageId: res.result.message_id, fileId: res.result.audio?.file_id };
  }

  if (!params.audioUrlOrFileId) {
    return { ok: false, error: 'Missing audio source.' };
  }
  const res = await callTelegramApi<{ message_id: number; audio?: { file_id: string } }>(
    'sendAudio',
    {
      chat_id: params.chatId,
      audio: params.audioUrlOrFileId,
      caption: params.caption ? params.caption.slice(0, 1024) : undefined,
      parse_mode: params.caption ? 'HTML' : undefined,
      title: params.title?.slice(0, 64),
      performer: params.performer?.slice(0, 64),
      duration: params.duration && params.duration > 0 ? params.duration : undefined,
      reply_to_message_id: params.replyToMessageId,
      reply_markup: params.replyMarkup,
    }
  );
  if (!res.ok || !res.result) {
    return { ok: false, error: res.description || 'sendAudio failed.' };
  }
  return { ok: true, messageId: res.result.message_id, fileId: res.result.audio?.file_id };
}

export async function sendTelegramVideo(params: {
  chatId: number | string;
  videoUrlOrFileId?: string;
  videoBuffer?: Buffer;
  filename?: string;
  mimeType?: string;
  caption?: string;
  duration?: number;
  replyToMessageId?: number;
  replyMarkup?: Record<string, unknown>;
}): Promise<{ ok: true; messageId: number; fileId?: string } | { ok: false; error: string }> {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture) {
    return { ok: true, messageId: 0 };
  }

  if (params.videoBuffer) {
    const fd = new FormData();
    fd.append('chat_id', String(params.chatId));
    const blob = new Blob([new Uint8Array(params.videoBuffer)], {
      type: params.mimeType || 'video/mp4',
    });
    fd.append('video', blob, params.filename || 'video.mp4');
    fd.append('supports_streaming', 'true');
    if (params.caption) {
      fd.append('caption', params.caption.slice(0, 1024));
      fd.append('parse_mode', 'HTML');
    }
    if (params.duration && params.duration > 0) fd.append('duration', String(params.duration));
    if (params.replyToMessageId) fd.append('reply_to_message_id', String(params.replyToMessageId));
    if (params.replyMarkup) fd.append('reply_markup', JSON.stringify(params.replyMarkup));

    const res = await callTelegramMultipartApi<{
      message_id: number;
      video?: { file_id: string };
    }>('sendVideo', fd);
    if (!res.ok || !res.result) {
      return { ok: false, error: res.description || 'sendVideo upload failed.' };
    }
    return { ok: true, messageId: res.result.message_id, fileId: res.result.video?.file_id };
  }

  if (!params.videoUrlOrFileId) {
    return { ok: false, error: 'Missing video source.' };
  }
  const res = await callTelegramApi<{ message_id: number; video?: { file_id: string } }>(
    'sendVideo',
    {
      chat_id: params.chatId,
      video: params.videoUrlOrFileId,
      supports_streaming: true,
      caption: params.caption ? params.caption.slice(0, 1024) : undefined,
      parse_mode: params.caption ? 'HTML' : undefined,
      duration: params.duration && params.duration > 0 ? params.duration : undefined,
      reply_to_message_id: params.replyToMessageId,
      reply_markup: params.replyMarkup,
    }
  );
  if (!res.ok || !res.result) {
    return { ok: false, error: res.description || 'sendVideo failed.' };
  }
  return { ok: true, messageId: res.result.message_id, fileId: res.result.video?.file_id };
}

export async function getTelegramStickerSet(
  name: string
): Promise<{ ok: true; stickerSet: TelegramStickerSet } | { ok: false; error: string }> {
  const res = await callTelegramApi<TelegramStickerSet>('getStickerSet', { name });
  if (!res.ok || !res.result) {
    return { ok: false, error: res.description || 'Sticker set not found.' };
  }
  return { ok: true, stickerSet: res.result };
}

export async function uploadTelegramStickerFile(params: {
  userId: number | string;
  stickerBuffer: Buffer;
  stickerFormat: 'static' | 'animated' | 'video';
  filename?: string;
}): Promise<{ ok: true; fileId: string } | { ok: false; error: string }> {
  const fd = new FormData();
  fd.append('user_id', String(params.userId));
  fd.append('sticker_format', params.stickerFormat);
  const mime =
    params.stickerFormat === 'video'
      ? 'video/webm'
      : params.stickerFormat === 'animated'
      ? 'application/x-tgsticker'
      : 'image/webp';
  const ext =
    params.stickerFormat === 'video' ? 'webm' : params.stickerFormat === 'animated' ? 'tgs' : 'webp';
  const blob = new Blob([new Uint8Array(params.stickerBuffer)], { type: mime });
  fd.append('sticker', blob, params.filename || `sticker.${ext}`);
  const res = await callTelegramMultipartApi<{ file_id: string }>('uploadStickerFile', fd);
  if (!res.ok || !res.result?.file_id) {
    return { ok: false, error: res.description || 'uploadStickerFile failed.' };
  }
  return { ok: true, fileId: res.result.file_id };
}

function sanitizeUtf8(str: string | undefined, fallback = ''): string {
  if (!str) return fallback;
  try {
    return Buffer.from(String(str), 'utf8').toString('utf8').replace(/[\u0000-\u001F\u007F-\u009F]/g, '').trim() || fallback;
  } catch {
    return fallback;
  }
}

export async function createTelegramNewStickerSet(params: {
  userId: number | string;
  name: string;
  title: string;
  stickers: Array<{ sticker: string; format: 'static' | 'animated' | 'video'; emoji_list: string[] }>;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const safeName = sanitizeUtf8(params.name, 'krish_pack').replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 64);
  const safeTitle = sanitizeUtf8(params.title, 'Krish Sticker Pack').slice(0, 64);
  const safeStickers = params.stickers.map((s) => ({
    sticker: sanitizeUtf8(s.sticker, ''),
    format: s.format || 'static',
    emoji_list: Array.isArray(s.emoji_list) && s.emoji_list.length > 0 ? s.emoji_list.map(e => sanitizeUtf8(e, '✨')) : ['✨'],
  }));

  const res = await callTelegramApi<boolean>('createNewStickerSet', {
    user_id: Number(params.userId),
    name: safeName,
    title: safeTitle,
    stickers: safeStickers,
  });
  if (!res.ok) {
    if (res.description?.includes('Stickerpack_name_occupied') || res.description?.includes('name_occupied')) {
      const retryName = `${safeName.slice(0, 50)}_${crypto.randomBytes(2).toString('hex')}`;
      const retryRes = await callTelegramApi<boolean>('createNewStickerSet', {
        user_id: Number(params.userId),
        name: retryName,
        title: safeTitle,
        stickers: safeStickers,
      });
      if (retryRes.ok) return { ok: true };
      return { ok: false, error: retryRes.description || 'createNewStickerSet failed.' };
    }
    return { ok: false, error: res.description || 'createNewStickerSet failed.' };
  }
  return { ok: true };
}

export async function addTelegramStickerToSet(params: {
  userId: number | string;
  name: string;
  sticker: { sticker: string; format: 'static' | 'animated' | 'video'; emoji_list: string[] };
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const safeName = sanitizeUtf8(params.name, '').replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 64);
  const safeSticker = {
    sticker: sanitizeUtf8(params.sticker.sticker, ''),
    format: params.sticker.format || 'static',
    emoji_list: Array.isArray(params.sticker.emoji_list) && params.sticker.emoji_list.length > 0 ? params.sticker.emoji_list.map(e => sanitizeUtf8(e, '✨')) : ['✨'],
  };

  const res = await callTelegramApi<boolean>('addStickerToSet', {
    user_id: Number(params.userId),
    name: safeName,
    sticker: safeSticker,
  });
  if (!res.ok) {
    return { ok: false, error: res.description || 'addStickerToSet failed.' };
  }
  return { ok: true };
}

export async function deleteTelegramStickerFromSet(
  stickerFileId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await callTelegramApi<boolean>('deleteStickerFromSet', {
    sticker: stickerFileId,
  });
  if (!res.ok) {
    return { ok: false, error: res.description || 'deleteStickerFromSet failed.' };
  }
  return { ok: true };
}

export async function setTelegramStickerSetTitle(
  name: string,
  title: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await callTelegramApi<boolean>('setStickerSetTitle', {
    name,
    title: title.slice(0, 64),
  });
  if (!res.ok) {
    return { ok: false, error: res.description || 'setStickerSetTitle failed.' };
  }
  return { ok: true };
}

export async function sendTelegramInvoice(params: {
  chatId: number | string;
  title: string;
  description: string;
  payload: string;
  starsAmount: number;
  replyToMessageId?: number;
}): Promise<{ ok: true; messageId: number } | { ok: false; error: string }> {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture) {
    return { ok: true, messageId: 0 };
  }
  const amount = Math.max(1, Math.min(100_000, Math.round(params.starsAmount)));
  const res = await callTelegramApi<{ message_id: number }>('sendInvoice', {
    chat_id: params.chatId,
    title: params.title.slice(0, 32),
    description: params.description.slice(0, 255),
    payload: params.payload.slice(0, 128),
    provider_token: '',
    currency: 'XTR',
    prices: [{ label: `${amount} Telegram Stars`, amount }],
    reply_to_message_id: params.replyToMessageId,
  });
  if (!res.ok || !res.result) {
    return { ok: false, error: res.description || 'sendInvoice failed.' };
  }
  return { ok: true, messageId: res.result.message_id };
}

export async function answerPreCheckoutQuery(params: {
  preCheckoutQueryId: string;
  ok: boolean;
  errorMessage?: string;
}): Promise<boolean> {
  const res = await callTelegramApi<boolean>('answerPreCheckoutQuery', {
    pre_checkout_query_id: params.preCheckoutQueryId,
    ok: params.ok,
    error_message: params.ok ? undefined : (params.errorMessage || 'Payment verification failed.'),
  });
  return Boolean(res.ok);
}

export async function sendTelegramPhoto(params: {
  chatId: number | string;
  photoBuffer: Buffer;
  filename?: string;
  mimeType?: string;
  caption?: string;
  replyToMessageId?: number;
  replyMarkup?: Record<string, unknown>;
}): Promise<{ ok: true; messageId: number; fileId?: string } | { ok: false; error: string }> {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture) {
    return { ok: true, messageId: 0 };
  }
  const token = getBotToken();
  if (!token) return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not configured.' };

  const fd = new FormData();
  fd.append('chat_id', String(params.chatId));
  const blob = new Blob([new Uint8Array(params.photoBuffer)], {
    type: params.mimeType || 'image/png',
  });
  fd.append('photo', blob, params.filename || 'picwork_output.png');
  if (params.caption) {
    fd.append('caption', params.caption.slice(0, 1024));
    fd.append('parse_mode', 'HTML');
  }
  if (params.replyToMessageId) {
    fd.append('reply_to_message_id', String(params.replyToMessageId));
  }
  if (params.replyMarkup) {
    fd.append('reply_markup', JSON.stringify(params.replyMarkup));
  }

  try {
    const resp = await fetch(`${TELEGRAM_API_BASE}/bot${token}/sendPhoto`, {
      method: 'POST',
      body: fd,
    });
    const data = (await resp.json()) as TelegramApiResponse<{
      message_id: number;
      photo?: Array<{ file_id: string }>;
    }>;
    if (!data.ok || !data.result) {
      return { ok: false, error: data.description || 'sendPhoto upload failed.' };
    }
    const photos = data.result.photo || [];
    return {
      ok: true,
      messageId: data.result.message_id,
      fileId: photos[photos.length - 1]?.file_id,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'sendPhoto failed.' };
  }
}

export async function sendTelegramSticker(params: {
  chatId: number | string;
  stickerBuffer: Buffer;
  filename?: string;
  emoji?: string;
  replyToMessageId?: number;
}): Promise<{ ok: true; messageId: number; fileId?: string } | { ok: false; error: string }> {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture) {
    return { ok: true, messageId: 0 };
  }
  const token = getBotToken();
  if (!token) return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not configured.' };

  const fd = new FormData();
  fd.append('chat_id', String(params.chatId));
  const blob = new Blob([new Uint8Array(params.stickerBuffer)], {
    type: 'image/webp',
  });
  fd.append('sticker', blob, params.filename || 'krish_sticker.webp');
  if (params.emoji) fd.append('emoji', params.emoji);
  if (params.replyToMessageId) {
    fd.append('reply_to_message_id', String(params.replyToMessageId));
  }

  try {
    const resp = await fetch(`${TELEGRAM_API_BASE}/bot${token}/sendSticker`, {
      method: 'POST',
      body: fd,
    });
    const data = (await resp.json()) as TelegramApiResponse<{
      message_id: number;
      sticker?: { file_id: string };
    }>;
    if (!data.ok || !data.result) {
      return { ok: false, error: data.description || 'sendSticker upload failed.' };
    }
    return {
      ok: true,
      messageId: data.result.message_id,
      fileId: data.result.sticker?.file_id,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'sendSticker failed.' };
  }
}

export async function sendTelegramDocument(params: {
  chatId: number | string;
  documentBuffer: Buffer;
  filename: string;
  mimeType: string;
  caption?: string;
  replyToMessageId?: number;
}): Promise<{ ok: true; messageId: number; fileId?: string } | { ok: false; error: string }> {
  const activeCtx = getActiveBotContext();
  if (activeCtx?.dryRunCapture) {
    return { ok: true, messageId: 0 };
  }
  const token = getBotToken();
  if (!token) return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not configured.' };

  const fd = new FormData();
  fd.append('chat_id', String(params.chatId));
  const blob = new Blob([new Uint8Array(params.documentBuffer)], {
    type: params.mimeType,
  });
  fd.append('document', blob, params.filename);
  if (params.caption) {
    fd.append('caption', params.caption.slice(0, 1024));
    fd.append('parse_mode', 'HTML');
  }
  if (params.replyToMessageId) {
    fd.append('reply_to_message_id', String(params.replyToMessageId));
  }

  try {
    const resp = await fetch(`${TELEGRAM_API_BASE}/bot${token}/sendDocument`, {
      method: 'POST',
      body: fd,
    });
    const data = (await resp.json()) as TelegramApiResponse<{
      message_id: number;
      document?: { file_id: string };
    }>;
    if (!data.ok || !data.result) {
      return { ok: false, error: data.description || 'sendDocument upload failed.' };
    }
    return {
      ok: true,
      messageId: data.result.message_id,
      fileId: data.result.document?.file_id,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'sendDocument failed.' };
  }
}

export async function forwardTelegramMessage(params: {
  chatId: number | string;
  fromChatId: number | string;
  messageId: number;
  disableNotification?: boolean;
}): Promise<{ ok: true; messageId: number } | { ok: false; error: string }> {
  const res = await callTelegramApi<{ message_id: number }>('forwardMessage', {
    chat_id: params.chatId,
    from_chat_id: params.fromChatId,
    message_id: params.messageId,
    disable_notification: Boolean(params.disableNotification),
  });
  if (!res.ok || !res.result) {
    return { ok: false, error: res.description || 'forwardMessage failed.' };
  }
  return { ok: true, messageId: res.result.message_id };
}

export async function copyTelegramMessage(params: {
  chatId: number | string;
  fromChatId: number | string;
  messageId: number;
  caption?: string;
}): Promise<{ ok: true; messageId: number } | { ok: false; error: string }> {
  const payload: Record<string, unknown> = {
    chat_id: params.chatId,
    from_chat_id: params.fromChatId,
    message_id: params.messageId,
  };
  if (params.caption !== undefined) {
    payload.caption = params.caption.slice(0, 1024);
    payload.parse_mode = 'HTML';
  }
  const res = await callTelegramApi<{ message_id: number }>('copyMessage', payload);
  if (!res.ok || !res.result) {
    return { ok: false, error: res.description || 'copyMessage failed.' };
  }
  return { ok: true, messageId: res.result.message_id };
}

export async function getTelegramUserBio(userId: number | string): Promise<{
  ok: boolean;
  bio: string | null;
  error?: string;
}> {
  const res = await callTelegramApi<{ id: number; bio?: string }>('getChat', {
    chat_id: userId,
  });
  if (!res.ok || !res.result) {
    return { ok: false, bio: null, error: res.description };
  }
  return { ok: true, bio: typeof res.result.bio === 'string' ? res.result.bio : null };
}

export async function setTelegramChatSlowMode(params: {
  chatId: number | string;
  seconds: number;
}): Promise<{ ok: boolean; error?: string }> {
  const allowed = [0, 10, 30, 60, 300, 900, 3600];
  const target = allowed.reduce((prev, curr) =>
    Math.abs(curr - params.seconds) < Math.abs(prev - params.seconds) ? curr : prev
  );
  const res = await callTelegramApi<boolean>('setChatSlowModeDelay', {
    chat_id: params.chatId,
    slow_mode_delay: target,
  });
  if (!res.ok) {
    return { ok: false, error: res.description || 'setChatSlowModeDelay failed (Bot API / supergroup admin right required).' };
  }
  return { ok: true };
}

export async function sendTelegramDice(params: {
  chatId: number | string;
  emoji?: '🎲' | '🎯' | '🏀' | '⚽' | '🎳' | '🎰';
  replyToMessageId?: number;
}): Promise<{ ok: true; messageId: number; value: number; emoji: string } | { ok: false; error: string }> {
  const payload: Record<string, unknown> = {
    chat_id: params.chatId,
    emoji: params.emoji || '🎲',
  };
  if (params.replyToMessageId) {
    payload.reply_to_message_id = params.replyToMessageId;
  }
  const res = await callTelegramApi<{
    message_id: number;
    dice?: { emoji?: string; value?: number };
  }>('sendDice', payload);
  if (!res.ok || !res.result) {
    return { ok: false, error: res.description || 'Telegram sendDice failed.' };
  }
  return {
    ok: true,
    messageId: res.result.message_id,
    value: res.result.dice?.value ?? 1,
    emoji: res.result.dice?.emoji || params.emoji || '🎲',
  };
}

