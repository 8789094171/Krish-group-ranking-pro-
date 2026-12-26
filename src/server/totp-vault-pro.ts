/**
 * KRISH GROUP RANKING PRO — KRISH 2FA VAULT PRO
 * Encrypted RFC 6238 TOTP Secret Vault, QR Scanner & Backup Exporter (sharp + jsQR + qrcode),
 * Trusted User Sharing (otp_only / view_details), Personal scrypt Web Password Login,
 * HMAC Bearer Session Tokens, and KRISH Blockquote Front Style Telegram Bot Commands.
 */

import crypto from 'node:crypto';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import jsQR from 'jsqr';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { db } from '../db/index.ts';
import {
  botUsers,
  telegramUsers,
  totpVaultAuditLogs,
  totpVaultKeys,
  totpVaultShares,
  totpVaultUsers,
} from '../db/schema.ts';
import { escapeReplyHtml, formatKawaiiCard } from './bot-reply-formatter.ts';
import type { BroadcastCommandMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import { OFFICIAL_BOT_USERNAME } from './growth-module.ts';
import {
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  downloadTelegramFileBuffer,
  editTelegramMessageText,
  getVerifiedBotInfo,
  sendTelegramMessage,
  sendTelegramPhoto,
} from './telegram.ts';

export const TOTP_VAULT_COMMAND_NAMES = new Set([
  '2fa',
  'add2fa',
  '2faqr',
  'otp',
  '2fakeys',
  'share2fa',
  'revoke2fa',
  '2fadel',
]);

const VAULT_HEADER = '୨୧ KRISH 2FA VAULT PRO ୨୧';
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const MAX_QR_BYTES = 4 * 1024 * 1024;

const ephemeralProcessKey = crypto.randomBytes(32).toString('hex');

const jsQrDecoder =
  (jsQR as unknown as { default?: typeof jsQR }).default || jsQR;

function getMasterSecretMaterial(): string {
  const candidates = [
    process.env.TOTP_VAULT_ENCRYPTION_KEY,
    process.env.BOT_TOKEN_ENCRYPTION_KEY,
    process.env.TELEGRAM_WEBHOOK_SECRET,
    process.env.SQL_PASSWORD,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length >= 8) {
      return val.trim();
    }
  }
  return ephemeralProcessKey;
}

function getAesVaultKey(): Buffer {
  return crypto
    .createHash('sha256')
    .update(`krish-totp-vault-aes-v1:${getMasterSecretMaterial()}`)
    .digest();
}

export function encryptTotpSecret(plainSecret: string): string {
  const normalized = normalizeBase32Secret(plainSecret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getAesVaultKey(), iv);
  const encrypted = Buffer.concat([cipher.update(normalized, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptTotpSecret(cipherPayload: string): string {
  const parts = String(cipherPayload || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Encrypted 2FA secret payload has an invalid format.');
  }
  const [, ivHex, tagHex, dataHex] = parts;
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    getAesVaultKey(),
    Buffer.from(ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function normalizeBase32Secret(input: string): string {
  const clean = String(input || '')
    .trim()
    .toUpperCase()
    .replace(/[\s\-_=]/g, '');
  if (clean.length < 8 || clean.length > 256) {
    throw new Error('Base32 2FA secret must be at least 8 characters long.');
  }
  if (!/^[A-Z2-7]+$/.test(clean)) {
    throw new Error('Secret contains invalid characters. Only Base32 letters A-Z and digits 2-7 are allowed.');
  }
  return clean;
}

export function decodeBase32(secret: string): Buffer {
  const clean = normalizeBase32Secret(secret);
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < clean.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) {
      throw new Error('Invalid Base32 character in 2FA secret.');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bytes.length === 0) {
    throw new Error('Decoded Base32 secret cannot be empty.');
  }
  return Buffer.from(bytes);
}

export function normalizeTotpAlgorithm(algo?: string | null): 'SHA1' | 'SHA256' | 'SHA512' {
  const upper = String(algo || 'SHA1').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (upper === 'SHA256') return 'SHA256';
  if (upper === 'SHA512') return 'SHA512';
  return 'SHA1';
}

export function generateTotpCode(
  secretBase32: string,
  opts?: { digits?: number; period?: number; algorithm?: string },
  nowMs = Date.now()
): {
  code: string;
  secondsRemaining: number;
  period: number;
  digits: number;
  algorithm: 'SHA1' | 'SHA256' | 'SHA512';
  counter: number;
} {
  const key = decodeBase32(secretBase32);
  const digits = opts?.digits === 8 ? 8 : 6;
  const rawPeriod = Number(opts?.period || 30);
  const period = Number.isFinite(rawPeriod) && rawPeriod >= 15 && rawPeriod <= 120 ? Math.floor(rawPeriod) : 30;
  const algorithm = normalizeTotpAlgorithm(opts?.algorithm);

  const epochSeconds = Math.floor(nowMs / 1000);
  const counter = Math.floor(epochSeconds / period);
  const secondsRemaining = period - (epochSeconds % period);

  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter), 0);

  const nodeAlgo = algorithm === 'SHA256' ? 'sha256' : algorithm === 'SHA512' ? 'sha512' : 'sha1';
  const hmac = crypto.createHmac(nodeAlgo, key).update(counterBuf).digest();

  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const mod = 10 ** digits;
  const code = String(binary % mod).padStart(digits, '0');
  return {
    code,
    secondsRemaining,
    period,
    digits,
    algorithm,
    counter,
  };
}

export interface ParsedOtpAuthInput {
  issuer: string;
  accountLabel: string;
  secret: string;
  digits: 6 | 8;
  period: number;
  algorithm: 'SHA1' | 'SHA256' | 'SHA512';
}

export function parseOtpAuthUri(rawUri: string): ParsedOtpAuthInput {
  const trimmed = String(rawUri || '').trim();
  if (!/^otpauth:\/\//i.test(trimmed)) {
    throw new Error('Input is not an otpauth:// URI.');
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Malformed otpauth:// URI.');
  }

  const otpType = url.hostname.toLowerCase();
  if (otpType !== 'totp') {
    throw new Error(`Unsupported OTP type "${otpType || 'unknown'}". Only time-based (totp) keys are supported.`);
  }

  const rawLabel = decodeURIComponent(url.pathname.replace(/^\/+/, '').trim());
  let labelIssuer = '';
  let accountLabel = rawLabel;
  if (rawLabel.includes(':')) {
    const colonIdx = rawLabel.indexOf(':');
    labelIssuer = rawLabel.slice(0, colonIdx).trim();
    accountLabel = rawLabel.slice(colonIdx + 1).trim();
  }

  const queryIssuer = (url.searchParams.get('issuer') || '').trim();
  const issuer = (queryIssuer || labelIssuer || accountLabel || '2FA Service').slice(0, 64);
  const finalAccount = (accountLabel || queryIssuer || '').slice(0, 96);

  const rawSecret = url.searchParams.get('secret') || '';
  const secret = normalizeBase32Secret(rawSecret);

  const rawDigits = Number(url.searchParams.get('digits') || 6);
  const digits: 6 | 8 = rawDigits === 8 ? 8 : 6;

  const rawPeriod = Number(url.searchParams.get('period') || 30);
  const period = Number.isFinite(rawPeriod) && rawPeriod >= 15 && rawPeriod <= 120 ? Math.floor(rawPeriod) : 30;
  const algorithm = normalizeTotpAlgorithm(url.searchParams.get('algorithm'));

  return {
    issuer,
    accountLabel: finalAccount,
    secret,
    digits,
    period,
    algorithm,
  };
}

export function buildOtpAuthUri(params: {
  issuer: string;
  accountLabel?: string;
  secret: string;
  digits?: number;
  period?: number;
  algorithm?: string;
}): string {
  const issuer = String(params.issuer || '2FA Service').trim();
  const account = String(params.accountLabel || '').trim();
  const label = account ? `${issuer}:${account}` : issuer;
  const digits = params.digits === 8 ? 8 : 6;
  const period = params.period && params.period >= 15 && params.period <= 120 ? Math.floor(params.period) : 30;
  const algorithm = normalizeTotpAlgorithm(params.algorithm);
  const search = new URLSearchParams({
    secret: normalizeBase32Secret(params.secret),
    issuer,
    algorithm,
    digits: String(digits),
    period: String(period),
  });
  return `otpauth://totp/${encodeURIComponent(label)}?${search.toString()}`;
}

export async function decodeQrImageBuffer(
  buffer: Buffer
): Promise<{ ok: true; payload: string } | { ok: false; error: string }> {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, error: 'Image buffer is empty.' };
  }
  if (buffer.length > MAX_QR_BYTES) {
    return { ok: false, error: 'QR image exceeds the 4 MB maximum upload limit.' };
  }

  try {
    const { data, info } = await sharp(buffer)
      .rotate()
      .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const rgba = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
    const decoded = jsQrDecoder(rgba, info.width, info.height, {
      inversionAttempts: 'attemptBoth',
    });

    if (!decoded || !decoded.data?.trim()) {
      return {
        ok: false,
        error: 'No readable QR code found in the image. Ensure the QR code is sharp, uncropped, and well-lit.',
      };
    }

    return { ok: true, payload: decoded.data.trim() };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? `Unable to decode image: ${err.message}` : 'Unable to decode QR image.',
    };
  }
}

export async function generateQrPngBuffer(otpauthUri: string): Promise<Buffer> {
  return QRCode.toBuffer(otpauthUri, {
    type: 'png',
    width: 480,
    margin: 3,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#091124',
      light: '#ffffff',
    },
  });
}

function buildCountdownBar(secondsRemaining: number, period: number): string {
  const pct = Math.max(0, Math.min(100, Math.round((secondsRemaining / Math.max(1, period)) * 100)));
  const filled = Math.max(1, Math.round((pct / 100) * 10));
  return `${'▰'.repeat(filled)}${'▱'.repeat(Math.max(0, 10 - filled))} ${secondsRemaining}s`;
}

async function getBotDeepLinkUrl(startParam = '2fa'): Promise<string> {
  const info = await getVerifiedBotInfo().catch(() => null);
  const uname = (info?.username || OFFICIAL_BOT_USERNAME).replace(/^@/, '');
  return `https://t.me/${uname}?start=${encodeURIComponent(startParam)}`;
}

async function upsertVaultUserFromTelegram(from?: {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}): Promise<typeof totpVaultUsers.$inferSelect | null> {
  if (!from?.id) return null;
  const telegramUserId = String(from.id);
  const cleanUsername = from.username ? from.username.replace(/^@/, '').trim() : null;
  const displayName = [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || cleanUsername || `User ${telegramUserId}`;

  await db
    .insert(totpVaultUsers)
    .values({
      telegramUserId,
      telegramUsername: cleanUsername,
      displayName,
    })
    .onConflictDoUpdate({
      target: totpVaultUsers.telegramUserId,
      set: {
        ...(cleanUsername ? { telegramUsername: cleanUsername } : {}),
        displayName,
        updatedAt: new Date(),
      },
    });

  const [row] = await db
    .select()
    .from(totpVaultUsers)
    .where(eq(totpVaultUsers.telegramUserId, telegramUserId))
    .limit(1);
  return row || null;
}

async function logVaultAudit(params: {
  actorTelegramId: string;
  keyId?: number | null;
  action: string;
  detail: string;
}): Promise<void> {
  try {
    await db.insert(totpVaultAuditLogs).values({
      actorTelegramId: params.actorTelegramId,
      keyId: params.keyId ?? null,
      action: params.action,
      detail: params.detail.slice(0, 240),
    });
  } catch {
    // Non-fatal audit write
  }
}

async function resolveShareTargetUser(rawTarget: string): Promise<{
  telegramUserId: string;
  username: string | null;
  displayName: string;
} | null> {
  const clean = String(rawTarget || '').trim();
  if (!clean) return null;

  if (/^\d{4,20}$/.test(clean)) {
    const [vaultUser] = await db
      .select()
      .from(totpVaultUsers)
      .where(eq(totpVaultUsers.telegramUserId, clean))
      .limit(1);
    if (vaultUser) {
      return {
        telegramUserId: vaultUser.telegramUserId,
        username: vaultUser.telegramUsername || null,
        displayName: vaultUser.displayName,
      };
    }

    const [tgUser] = await db
      .select()
      .from(telegramUsers)
      .where(eq(telegramUsers.telegramUserId, clean))
      .limit(1);
    if (tgUser) {
      return {
        telegramUserId: tgUser.telegramUserId,
        username: tgUser.username || null,
        displayName: [tgUser.firstName, tgUser.lastName].filter(Boolean).join(' ').trim() || `User ${clean}`,
      };
    }

    return {
      telegramUserId: clean,
      username: null,
      displayName: `User ${clean}`,
    };
  }

  const handle = clean.replace(/^@/, '').trim();
  if (!/^[A-Za-z0-9_]{3,64}$/.test(handle)) return null;

  const [vaultUser] = await db
    .select()
    .from(totpVaultUsers)
    .where(ilike(totpVaultUsers.telegramUsername, handle))
    .limit(1);
  if (vaultUser) {
    return {
      telegramUserId: vaultUser.telegramUserId,
      username: vaultUser.telegramUsername || handle,
      displayName: vaultUser.displayName,
    };
  }

  const [tgUser] = await db
    .select()
    .from(telegramUsers)
    .where(ilike(telegramUsers.username, handle))
    .limit(1);
  if (tgUser) {
    return {
      telegramUserId: tgUser.telegramUserId,
      username: tgUser.username || handle,
      displayName: [tgUser.firstName, tgUser.lastName].filter(Boolean).join(' ').trim() || `@${handle}`,
    };
  }

  const [bUser] = await db
    .select()
    .from(botUsers)
    .where(ilike(botUsers.username, handle))
    .limit(1);
  if (bUser) {
    return {
      telegramUserId: bUser.telegramUserId,
      username: bUser.username || handle,
      displayName: [bUser.firstName, bUser.lastName].filter(Boolean).join(' ').trim() || `@${handle}`,
    };
  }

  return null;
}

interface AccessibleKeyRecord {
  key: typeof totpVaultKeys.$inferSelect;
  accessRole: 'owner' | 'shared';
  sharePermission: 'owner' | 'otp_only' | 'view_details';
  sharedById?: string;
}

async function listAccessibleKeysForUser(
  telegramUserId: string,
  searchQuery?: string
): Promise<AccessibleKeyRecord[]> {
  const q = String(searchQuery || '').trim();
  const ownedConditions = [
    eq(totpVaultKeys.ownerTelegramId, telegramUserId),
    eq(totpVaultKeys.isDeleted, false),
  ];
  if (q) {
    ownedConditions.push(
      or(
        ilike(totpVaultKeys.issuer, `%${q}%`),
        ilike(totpVaultKeys.accountLabel, `%${q}%`),
        ilike(totpVaultKeys.category, `%${q}%`)
      )!
    );
  }

  const ownedRows = await db
    .select()
    .from(totpVaultKeys)
    .where(and(...ownedConditions))
    .orderBy(desc(totpVaultKeys.updatedAt), desc(totpVaultKeys.id));

  const sharedRows = await db
    .select({
      key: totpVaultKeys,
      share: totpVaultShares,
    })
    .from(totpVaultShares)
    .innerJoin(totpVaultKeys, eq(totpVaultShares.keyId, totpVaultKeys.id))
    .where(
      and(
        eq(totpVaultShares.sharedWithTelegramId, telegramUserId),
        eq(totpVaultShares.isActive, true),
        eq(totpVaultKeys.isDeleted, false),
        ...(q
          ? [
              or(
                ilike(totpVaultKeys.issuer, `%${q}%`),
                ilike(totpVaultKeys.accountLabel, `%${q}%`)
              )!,
            ]
          : [])
      )
    )
    .orderBy(desc(totpVaultShares.updatedAt));

  const seenIds = new Set<number>();
  const combined: AccessibleKeyRecord[] = [];
  for (const row of ownedRows) {
    seenIds.add(row.id);
    combined.push({
      key: row,
      accessRole: 'owner',
      sharePermission: 'owner',
    });
  }
  for (const row of sharedRows) {
    if (seenIds.has(row.key.id)) continue;
    combined.push({
      key: row.key,
      accessRole: 'shared',
      sharePermission: row.share.permission === 'view_details' ? 'view_details' : 'otp_only',
      sharedById: row.share.ownerTelegramId,
    });
  }
  return combined;
}

async function findAccessibleKeyBySelector(
  telegramUserId: string,
  selector: string,
  ownerOnly = false
): Promise<AccessibleKeyRecord | null> {
  const clean = String(selector || '').trim();
  if (!clean) return null;

  if (/^\d+$/.test(clean)) {
    const id = Number(clean);
    const [owned] = await db
      .select()
      .from(totpVaultKeys)
      .where(
        and(
          eq(totpVaultKeys.id, id),
          eq(totpVaultKeys.ownerTelegramId, telegramUserId),
          eq(totpVaultKeys.isDeleted, false)
        )
      )
      .limit(1);
    if (owned) {
      return { key: owned, accessRole: 'owner', sharePermission: 'owner' };
    }
    if (ownerOnly) return null;

    const [shared] = await db
      .select({ key: totpVaultKeys, share: totpVaultShares })
      .from(totpVaultShares)
      .innerJoin(totpVaultKeys, eq(totpVaultShares.keyId, totpVaultKeys.id))
      .where(
        and(
          eq(totpVaultKeys.id, id),
          eq(totpVaultShares.sharedWithTelegramId, telegramUserId),
          eq(totpVaultShares.isActive, true),
          eq(totpVaultKeys.isDeleted, false)
        )
      )
      .limit(1);
    if (shared) {
      return {
        key: shared.key,
        accessRole: 'shared',
        sharePermission: shared.share.permission === 'view_details' ? 'view_details' : 'otp_only',
        sharedById: shared.share.ownerTelegramId,
      };
    }
    return null;
  }

  const matches = await listAccessibleKeysForUser(telegramUserId, clean);
  if (ownerOnly) {
    return matches.find((m) => m.accessRole === 'owner') || null;
  }
  return matches[0] || null;
}

async function createEncryptedTotpKeyRecord(params: {
  ownerTelegramId: string;
  issuer: string;
  accountLabel?: string;
  secret: string;
  digits?: number;
  period?: number;
  algorithm?: string;
  category?: string;
  notes?: string;
  sourceLabel?: string;
}): Promise<typeof totpVaultKeys.$inferSelect> {
  const normalizedSecret = normalizeBase32Secret(params.secret);
  const encryptedSecret = encryptTotpSecret(normalizedSecret);
  const digits = params.digits === 8 ? 8 : 6;
  const period =
    params.period && params.period >= 15 && params.period <= 120 ? Math.floor(params.period) : 30;
  const algorithm = normalizeTotpAlgorithm(params.algorithm);

  const [created] = await db
    .insert(totpVaultKeys)
    .values({
      ownerTelegramId: params.ownerTelegramId,
      issuer: params.issuer.trim().slice(0, 64) || '2FA Service',
      accountLabel: String(params.accountLabel || '').trim().slice(0, 96),
      encryptedSecret,
      digits,
      period,
      algorithm,
      category: String(params.category || 'Personal').trim().slice(0, 32) || 'Personal',
      notes: String(params.notes || '').trim().slice(0, 200),
    })
    .returning();

  await logVaultAudit({
    actorTelegramId: params.ownerTelegramId,
    keyId: created.id,
    action: 'key_added',
    detail: `Added ${created.issuer}${created.accountLabel ? ` (${created.accountLabel})` : ''} via ${params.sourceLabel || 'vault'}.`,
  });

  return created;
}

function buildLiveOtpCardPayload(entry: AccessibleKeyRecord): {
  text: string;
  replyMarkup: Record<string, unknown>;
} {
  const plainSecret = decryptTotpSecret(entry.key.encryptedSecret);
  const totp = generateTotpCode(plainSecret, {
    digits: entry.key.digits,
    period: entry.key.period,
    algorithm: entry.key.algorithm,
  });

  const formattedCode =
    totp.code.length === 6 ? `${totp.code.slice(0, 3)} ${totp.code.slice(3)}` : `${totp.code.slice(0, 4)} ${totp.code.slice(4)}`;
  const bar = buildCountdownBar(totp.secondsRemaining, totp.period);
  const roleLabel =
    entry.accessRole === 'owner'
      ? 'OWNER'
      : entry.sharePermission === 'view_details'
        ? 'SHARED (VIEW)'
        : 'SHARED (OTP ONLY)';

  const text = formatKawaiiCard({
    theme: 'security',
    headerLabel: VAULT_HEADER,
    title: `${entry.key.issuer}`,
    statusBadge: roleLabel,
    lines: [
      entry.key.accountLabel
        ? `❖ Account: <b>${escapeReplyHtml(entry.key.accountLabel)}</b>`
        : null,
      `❖ Live OTP Code: <code>${escapeReplyHtml(totp.code)}</code>  (<b>${escapeReplyHtml(formattedCode)}</b>)`,
      `❖ Valid Timer: <code>${escapeReplyHtml(bar)}</code>`,
      `❖ Key ID: <code>#${entry.key.id}</code> · <code>${totp.digits}d / ${totp.period}s / ${totp.algorithm}</code>`,
      entry.accessRole === 'owner'
        ? `❖ Usage: <code>${entry.key.useCount}</code> code checks`
        : `❖ Shared by ID: <code>${escapeReplyHtml(entry.sharedById || 'trusted')}</code>`,
    ],
    footer: 'Tap Refresh OTP for the latest code or Backup QR in DM.',
  });

  const rows: Array<Array<{ text: string; callback_data?: string; url?: string }>> = [
    [
      { text: '🔄 Refresh OTP', callback_data: `2fa:otp:${entry.key.id}` },
      ...(entry.accessRole === 'owner'
        ? [{ text: '🖼️ Backup QR', callback_data: `2fa:qr:${entry.key.id}` }]
        : []),
    ],
  ];
  if (entry.accessRole === 'owner') {
    rows.push([
      { text: '🤝 Shares', callback_data: `2fa:shares:${entry.key.id}` },
      { text: '🗑️ Delete Key', callback_data: `2fa:delask:${entry.key.id}` },
    ]);
  }
  rows.push([
    { text: '🔑 All Keys', callback_data: '2fa:keys:1' },
    { text: '🛡️ Vault Hub', callback_data: '2fa:hub' },
  ]);

  return { text, replyMarkup: { inline_keyboard: rows } };
}

async function renderVaultHubPayload(telegramUserId: string): Promise<{
  text: string;
  replyMarkup: Record<string, unknown>;
}> {
  const keys = await listAccessibleKeysForUser(telegramUserId);
  const ownedCount = keys.filter((k) => k.accessRole === 'owner').length;
  const sharedCount = keys.filter((k) => k.accessRole === 'shared').length;

  const text = formatKawaiiCard({
    theme: 'security',
    headerLabel: VAULT_HEADER,
    title: 'ENCRYPTED 2FA AUTHENTICATOR VAULT',
    statusBadge: `${ownedCount} OWNED · ${sharedCount} SHARED`,
    lines: [
      `❖ Owned Keys: <b>${ownedCount}</b> · Shared With You: <b>${sharedCount}</b>`,
      `❖ Encryption: <b>AES-256-GCM</b> at rest · <b>RFC 6238</b> TOTP`,
      `✦ <b>Bot Commands (DM Safe)</b> ✦`,
      `❖ <code>/add2fa GitHub SECRETKEY</code> or paste <code>otpauth://totp/...</code>`,
      `❖ <code>/2faqr</code> — Upload or reply to any 2FA QR image`,
      `❖ <code>/otp [name_or_id]</code> — Generate live 6/8-digit OTP anytime`,
      `❖ <code>/2fakeys [search]</code> — Browse & manage all saved keys`,
      `❖ <code>/share2fa &lt;id&gt; &lt;@user|id&gt;</code> · <code>/revoke2fa &lt;id&gt; &lt;@user&gt;</code>`,
      `❖ <code>/2fadel &lt;id_or_name&gt;</code> — Delete key & revoke shares`,
    ],
    footer: 'Secrets stay encrypted inside Bot DM and are never shown in public groups.',
  });

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [
    [
      { text: `🔑 My Keys (${keys.length})`, callback_data: '2fa:keys:1' },
      { text: '🔄 Refresh Hub', callback_data: '2fa:hub' },
    ],
    [{ text: '✕ Close', callback_data: '2fa:close' }],
  ];

  return { text, replyMarkup: { inline_keyboard: keyboard } };
}

async function renderVaultKeysListPayload(
  telegramUserId: string,
  page = 1,
  searchQuery?: string
): Promise<{
  text: string;
  replyMarkup: Record<string, unknown>;
}> {
  const all = await listAccessibleKeysForUser(telegramUserId, searchQuery);
  const pageSize = 6;
  const totalPages = Math.max(1, Math.ceil(all.length / pageSize));
  const safePage = Math.max(1, Math.min(totalPages, page));
  const slice = all.slice((safePage - 1) * pageSize, safePage * pageSize);

  const lines: Array<string | null> =
    slice.length > 0
      ? slice.map((item) => {
          const totp = generateTotpCode(decryptTotpSecret(item.key.encryptedSecret), {
            digits: item.key.digits,
            period: item.key.period,
            algorithm: item.key.algorithm,
          });
          const tag = item.accessRole === 'owner' ? 'OWNED' : 'SHARED';
          const acct = item.key.accountLabel ? ` · ${escapeReplyHtml(item.key.accountLabel)}` : '';
          return `❖ <code>#${item.key.id}</code> <b>${escapeReplyHtml(item.key.issuer)}</b>${acct} — <code>${totp.code}</code> (${totp.secondsRemaining}s) [${tag}]`;
        })
      : [
          searchQuery
            ? `<i>No 2FA keys matched "${escapeReplyHtml(searchQuery)}".</i>`
            : '<i>Your 2FA vault is empty. Send /add2fa Issuer SECRET or upload a QR photo in DM!</i>',
        ];

  const text = formatKawaiiCard({
    theme: 'security',
    headerLabel: VAULT_HEADER,
    title: searchQuery ? `2FA KEYS MATCHING "${searchQuery}"` : 'YOUR 2FA KEY VAULT',
    statusBadge: `PAGE ${safePage}/${totalPages}`,
    lines,
    footer: 'Tap a key below to inspect, refresh OTP, share, or export QR backup.',
  });

  const rows: Array<Array<{ text: string; callback_data?: string }>> = [];
  for (let i = 0; i < slice.length; i += 2) {
    const pair = slice.slice(i, i + 2).map((item) => ({
      text: `🔑 #${item.key.id} ${item.key.issuer.slice(0, 14)}`,
      callback_data: `2fa:key:${item.key.id}`,
    }));
    rows.push(pair);
  }

  if (totalPages > 1) {
    const pager: Array<{ text: string; callback_data: string }> = [];
    if (safePage > 1) pager.push({ text: '« Prev', callback_data: `2fa:keys:${safePage - 1}` });
    pager.push({ text: `${safePage}/${totalPages}`, callback_data: `2fa:keys:${safePage}` });
    if (safePage < totalPages) pager.push({ text: 'Next »', callback_data: `2fa:keys:${safePage + 1}` });
    rows.push(pager);
  }

  rows.push([
    { text: '🔄 Refresh Codes', callback_data: `2fa:keys:${safePage}` },
    { text: '🛡️ Vault Hub', callback_data: '2fa:hub' },
  ]);

  return { text, replyMarkup: { inline_keyboard: rows } };
}

async function renderKeySharesPayload(
  ownerTelegramId: string,
  keyId: number
): Promise<{
  text: string;
  replyMarkup: Record<string, unknown>;
} | null> {
  const [key] = await db
    .select()
    .from(totpVaultKeys)
    .where(
      and(
        eq(totpVaultKeys.id, keyId),
        eq(totpVaultKeys.ownerTelegramId, ownerTelegramId),
        eq(totpVaultKeys.isDeleted, false)
      )
    )
    .limit(1);
  if (!key) return null;

  const shares = await db
    .select()
    .from(totpVaultShares)
    .where(and(eq(totpVaultShares.keyId, keyId), eq(totpVaultShares.isActive, true)))
    .orderBy(desc(totpVaultShares.createdAt));

  const lines =
    shares.length > 0
      ? shares.map(
          (s) =>
            `❖ <b>${s.sharedWithUsername ? `@${escapeReplyHtml(s.sharedWithUsername)}` : `ID ${escapeReplyHtml(s.sharedWithTelegramId)}`}</b> (<code>${escapeReplyHtml(s.sharedWithTelegramId)}</code>) · <code>${escapeReplyHtml(s.permission)}</code>`
        )
      : [
          '<i>This key is private (not shared with anyone yet).</i>',
          `<i>Use <code>/share2fa ${key.id} @username otp_only</code> in DM to share access.</i>`,
        ];

  const text = formatKawaiiCard({
    theme: 'security',
    headerLabel: VAULT_HEADER,
    title: `TRUSTED SHARES — ${key.issuer} (#${key.id})`,
    statusBadge: `${shares.length} ACTIVE`,
    lines,
    footer: 'Tap a recipient below to revoke access immediately.',
  });

  const rows: Array<Array<{ text: string; callback_data: string }>> = shares.slice(0, 6).map((s) => [
    {
      text: `🚫 Revoke ${s.sharedWithUsername ? `@${s.sharedWithUsername}` : s.sharedWithTelegramId}`,
      callback_data: `2fa:revoke:${s.id}:${key.id}`,
    },
  ]);

  rows.push([
    { text: '« Back to Key', callback_data: `2fa:key:${key.id}` },
    { text: '🔑 All Keys', callback_data: '2fa:keys:1' },
  ]);

  return { text, replyMarkup: { inline_keyboard: rows } };
}

async function sendPrivateOnlyWarning(params: {
  chatId: number | string;
  replyToMessageId?: number;
  command: string;
  deletedSensitiveInput?: boolean;
}): Promise<{ handled: boolean; reason: string; replyMessageId?: number }> {
  const deepLink = await getBotDeepLinkUrl('2fa');
  const html = formatKawaiiCard({
    theme: 'security',
    headerLabel: VAULT_HEADER,
    title: 'PRIVATE DM REQUIRED FOR 2FA VAULT',
    statusBadge: 'SECURITY SHIELD',
    lines: [
      params.deletedSensitiveInput
        ? '❖ Your message was removed from this public group to protect your 2FA secret/password.'
        : `❖ <code>/${escapeReplyHtml(params.command)}</code> contains private 2FA credentials or OTP codes.`,
      '❖ For your account security, manage 2FA keys, QR scans, passwords, and OTPs only in Private DM with the bot.',
    ],
    footer: 'Never share TOTP secrets or recovery codes in public groups.',
  });

  const res = await sendTelegramMessage({
    chatId: params.chatId,
    text: html,
    replyToMessageId: params.deletedSensitiveInput ? undefined : params.replyToMessageId,
    replyMarkup: {
      inline_keyboard: [[{ text: '🔐 Open Private 2FA Vault DM', url: deepLink }]],
    },
  });
  return {
    handled: true,
    reason: '2fa_private_dm_required',
    replyMessageId: res.ok ? res.messageId : undefined,
  };
}

export async function handlePrivateDmTotpAutoDetect(
  msg: BroadcastCommandMessage
): Promise<{ handled: boolean; reason: string; replyMessageId?: number }> {
  if (msg.chat.type !== 'private' || !msg.from?.id) {
    return { handled: false, reason: 'not_private_user' };
  }

  const rawText = (msg.text || msg.caption || '').trim();
  if (rawText.startsWith('/')) {
    return { handled: false, reason: 'is_command' };
  }

  // Case 1: Direct otpauth://totp/... URI pasted in Private DM
  if (/^otpauth:\/\/totp\//i.test(rawText)) {
    const user = await upsertVaultUserFromTelegram(msg.from);
    const ownerId = user?.telegramUserId || String(msg.from.id);
    try {
      const parsed = parseOtpAuthUri(rawText);
      const created = await createEncryptedTotpKeyRecord({
        ownerTelegramId: ownerId,
        issuer: parsed.issuer,
        accountLabel: parsed.accountLabel,
        secret: parsed.secret,
        digits: parsed.digits,
        period: parsed.period,
        algorithm: parsed.algorithm,
        sourceLabel: 'dm-otpauth-uri',
      });
      const payload = buildLiveOtpCardPayload({
        key: created,
        accessRole: 'owner',
        sharePermission: 'owner',
      });
      const res = await sendTelegramMessage({
        chatId: msg.chat.id,
        text: payload.text,
        replyToMessageId: msg.message_id,
        replyMarkup: payload.replyMarkup,
      });
      return {
        handled: true,
        reason: '2fa_dm_otpauth_saved',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    } catch (err) {
      const res = await sendTelegramMessage({
        chatId: msg.chat.id,
        text: formatKawaiiCard({
          theme: 'error',
          headerLabel: VAULT_HEADER,
          title: 'INVALID OTPAUTH URI',
          lines: [
            `❖ ${escapeReplyHtml(err instanceof Error ? err.message : 'Unable to parse otpauth:// URI.')}`,
            '❖ Expected format: <code>otpauth://totp/Issuer:account?secret=BASE32&amp;issuer=Issuer</code>',
          ],
        }),
        replyToMessageId: msg.message_id,
      });
      return {
        handled: true,
        reason: '2fa_dm_otpauth_invalid',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }
  }

  // Case 2: Direct QR Photo sent in Private DM -> detect if it's an otpauth:// QR code
  if (msg.photo && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1];
    if (!largest?.file_id) {
      return { handled: false, reason: 'no_photo_file' };
    }
    const downloaded = await downloadTelegramFileBuffer(largest.file_id, MAX_QR_BYTES);
    if (!downloaded.ok) {
      return { handled: false, reason: 'dm_photo_download_failed' };
    }
    const qrDecoded = await decodeQrImageBuffer(downloaded.buffer);
    if (!qrDecoded.ok || !/^otpauth:\/\//i.test(qrDecoded.payload)) {
      // Not a 2FA QR photo — let normal DM pipelines handle other photos cleanly
      return { handled: false, reason: 'not_totp_qr' };
    }

    const user = await upsertVaultUserFromTelegram(msg.from);
    const ownerId = user?.telegramUserId || String(msg.from.id);
    try {
      const parsed = parseOtpAuthUri(qrDecoded.payload);
      const created = await createEncryptedTotpKeyRecord({
        ownerTelegramId: ownerId,
        issuer: parsed.issuer,
        accountLabel: parsed.accountLabel,
        secret: parsed.secret,
        digits: parsed.digits,
        period: parsed.period,
        algorithm: parsed.algorithm,
        sourceLabel: 'dm-qr-photo',
      });
      const payload = buildLiveOtpCardPayload({
        key: created,
        accessRole: 'owner',
        sharePermission: 'owner',
      });
      const res = await sendTelegramMessage({
        chatId: msg.chat.id,
        text: payload.text,
        replyToMessageId: msg.message_id,
        replyMarkup: payload.replyMarkup,
      });
      return {
        handled: true,
        reason: '2fa_dm_qr_saved',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    } catch (err) {
      const res = await sendTelegramMessage({
        chatId: msg.chat.id,
        text: formatKawaiiCard({
          theme: 'error',
          headerLabel: VAULT_HEADER,
          title: 'UNSUPPORTED 2FA QR CODE',
          lines: [
            `❖ ${escapeReplyHtml(err instanceof Error ? err.message : 'Unable to save QR key.')}`,
          ],
        }),
        replyToMessageId: msg.message_id,
      });
      return {
        handled: true,
        reason: '2fa_dm_qr_error',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }
  }

  return { handled: false, reason: 'not_totp_dm_input' };
}

export async function handleTotpVaultCommand(params: {
  command: string;
  argsText: string;
  msg: BroadcastCommandMessage;
}): Promise<{ handled: boolean; reason: string; replyMessageId?: number }> {
  const cmd = params.command.toLowerCase();
  if (!TOTP_VAULT_COMMAND_NAMES.has(cmd)) {
    return { handled: false, reason: 'not_totp_command' };
  }

  if (!params.msg.from?.id) {
    return { handled: true, reason: '2fa_missing_sender' };
  }

  const user = await upsertVaultUserFromTelegram(params.msg.from);
  const actorId = user?.telegramUserId || String(params.msg.from.id);
  const isPrivate = params.msg.chat.type === 'private';
  const args = params.argsText.trim();

  // Safety barrier for public groups/supergroups
  if (!isPrivate) {
    const containsSensitive =
      Boolean(args && cmd === 'add2fa') ||
      Boolean(params.msg.photo?.length && cmd === '2faqr');
    if (containsSensitive) {
      await deleteTelegramMessage({
        chatId: params.msg.chat.id,
        messageId: params.msg.message_id,
      }).catch(() => undefined);
    }

    if (cmd === '2fa') {
      const deepLink = await getBotDeepLinkUrl('2fa');
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'security',
          headerLabel: VAULT_HEADER,
          title: 'KRISH 2FA VAULT PRO',
          statusBadge: 'AES-256-GCM VAULT',
          lines: [
            '❖ Store TOTP secrets safely, scan QR codes, generate live OTPs anytime, and share keys with trusted users.',
            '❖ Manage everything privately inside Bot DM for maximum security.',
          ],
          footer: 'Tap below to open your encrypted Private 2FA Vault.',
        }),
        replyMarkup: {
          inline_keyboard: [[{ text: '🔐 Open Private 2FA Vault DM', url: deepLink }]],
        },
      });
      return {
        handled: true,
        reason: '2fa_group_intro',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    return sendPrivateOnlyWarning({
      chatId: params.msg.chat.id,
      replyToMessageId: params.msg.message_id,
      command: cmd,
      deletedSensitiveInput: containsSensitive,
    });
  }

  // ---- PRIVATE DM EXECUTION ----

  if (cmd === '2fa') {
    const hub = await renderVaultHubPayload(actorId);
    const res = await sendTelegramMessage({
      chatId: params.msg.chat.id,
      text: hub.text,
      replyToMessageId: params.msg.message_id,
      replyMarkup: hub.replyMarkup,
    });
    return {
      handled: true,
      reason: '2fa_hub',
      replyMessageId: res.ok ? res.messageId : undefined,
    };
  }

  if (cmd === '2fakeys') {
    const view = await renderVaultKeysListPayload(actorId, 1, args || undefined);
    const res = await sendTelegramMessage({
      chatId: params.msg.chat.id,
      text: view.text,
      replyToMessageId: params.msg.message_id,
      replyMarkup: view.replyMarkup,
    });
    return {
      handled: true,
      reason: '2fa_keys_list',
      replyMessageId: res.ok ? res.messageId : undefined,
    };
  }

  if (cmd === 'add2fa') {
    if (!args) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'security',
          headerLabel: VAULT_HEADER,
          title: 'ADD A 2FA KEY',
          lines: [
            '❖ Manual Secret: <code>/add2fa GitHub JBSWY3DPEHPK3PXP [account]</code>',
            '❖ Full URI: <code>/add2fa otpauth://totp/GitHub:krish?secret=...</code>',
            '❖ QR Photo: Send or reply to a QR photo with <code>/2faqr</code> (or just drop the QR image here in DM!).',
          ],
        }),
      });
      return {
        handled: true,
        reason: '2fa_add_usage',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    try {
      let created: typeof totpVaultKeys.$inferSelect;
      if (/^otpauth:\/\//i.test(args)) {
        const parsed = parseOtpAuthUri(args);
        created = await createEncryptedTotpKeyRecord({
          ownerTelegramId: actorId,
          issuer: parsed.issuer,
          accountLabel: parsed.accountLabel,
          secret: parsed.secret,
          digits: parsed.digits,
          period: parsed.period,
          algorithm: parsed.algorithm,
          sourceLabel: 'command-otpauth',
        });
      } else {
        const tokens = args.split(/\s+/).filter(Boolean);
        if (tokens.length < 2) {
          throw new Error('Provide both an issuer name and Base32 secret. Example: /add2fa GitHub JBSWY3DPEHPK3PXP my@email.com');
        }
        const [issuer, secret, ...accountRest] = tokens;
        created = await createEncryptedTotpKeyRecord({
          ownerTelegramId: actorId,
          issuer,
          secret,
          accountLabel: accountRest.join(' '),
          sourceLabel: 'command-manual',
        });
      }

      const payload = buildLiveOtpCardPayload({
        key: created,
        accessRole: 'owner',
        sharePermission: 'owner',
      });
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        text: payload.text,
        replyToMessageId: params.msg.message_id,
        replyMarkup: payload.replyMarkup,
      });
      return {
        handled: true,
        reason: '2fa_key_added',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    } catch (err) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'error',
          headerLabel: VAULT_HEADER,
          title: 'UNABLE TO SAVE 2FA KEY',
          lines: [
            `❖ ${escapeReplyHtml(err instanceof Error ? err.message : 'Invalid 2FA key format.')}`,
            '❖ Usage: <code>/add2fa ServiceName BASE32SECRET [account]</code>',
          ],
        }),
      });
      return {
        handled: true,
        reason: '2fa_key_add_failed',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }
  }

  if (cmd === '2faqr') {
    const photos =
      (params.msg.photo && params.msg.photo.length > 0 ? params.msg.photo : null) ||
      (params.msg.reply_to_message?.photo && params.msg.reply_to_message.photo.length > 0
        ? params.msg.reply_to_message.photo
        : null);

    if (!photos) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'security',
          headerLabel: VAULT_HEADER,
          title: 'SCAN 2FA QR CODE',
          lines: [
            '❖ Reply to any 2FA QR screenshot with <code>/2faqr</code>, or upload the QR image with <code>/2faqr</code> in the caption.',
            '❖ Supported payloads: standard <code>otpauth://totp/...</code> authenticator QR codes.',
          ],
        }),
      });
      return {
        handled: true,
        reason: '2fa_qr_prompt',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    const largest = photos[photos.length - 1];
    const downloaded = await downloadTelegramFileBuffer(largest.file_id, MAX_QR_BYTES);
    if (!downloaded.ok) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'error',
          headerLabel: VAULT_HEADER,
          title: 'QR DOWNLOAD FAILED',
          lines: [`❖ ${escapeReplyHtml(downloaded.error)}`],
        }),
      });
      return {
        handled: true,
        reason: '2fa_qr_download_failed',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    const decoded = await decodeQrImageBuffer(downloaded.buffer);
    if (!decoded.ok) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'error',
          headerLabel: VAULT_HEADER,
          title: 'QR DECODE FAILED',
          lines: [`❖ ${escapeReplyHtml(decoded.error)}`],
        }),
      });
      return {
        handled: true,
        reason: '2fa_qr_decode_failed',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    try {
      const parsed = parseOtpAuthUri(decoded.payload);
      const created = await createEncryptedTotpKeyRecord({
        ownerTelegramId: actorId,
        issuer: parsed.issuer,
        accountLabel: parsed.accountLabel,
        secret: parsed.secret,
        digits: parsed.digits,
        period: parsed.period,
        algorithm: parsed.algorithm,
        sourceLabel: 'command-2faqr',
      });
      const payload = buildLiveOtpCardPayload({
        key: created,
        accessRole: 'owner',
        sharePermission: 'owner',
      });
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        text: payload.text,
        replyToMessageId: params.msg.message_id,
        replyMarkup: payload.replyMarkup,
      });
      return {
        handled: true,
        reason: '2fa_qr_imported',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    } catch (err) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'error',
          headerLabel: VAULT_HEADER,
          title: 'QR PAYLOAD IS NOT A TOTP KEY',
          lines: [
            `❖ ${escapeReplyHtml(err instanceof Error ? err.message : 'Invalid otpauth payload inside QR.')}`,
          ],
        }),
      });
      return {
        handled: true,
        reason: '2fa_qr_invalid_uri',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }
  }

  if (cmd === 'otp') {
    if (!args) {
      const view = await renderVaultKeysListPayload(actorId, 1);
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        text: view.text,
        replyToMessageId: params.msg.message_id,
        replyMarkup: view.replyMarkup,
      });
      return {
        handled: true,
        reason: '2fa_otp_overview',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    const found = await findAccessibleKeyBySelector(actorId, args, false);
    if (!found) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'error',
          headerLabel: VAULT_HEADER,
          title: '2FA KEY NOT FOUND',
          lines: [
            `❖ No owned or shared key matched "<code>${escapeReplyHtml(args)}</code>".`,
            '❖ Use <code>/2fakeys</code> to view your key IDs and labels.',
          ],
        }),
      });
      return {
        handled: true,
        reason: '2fa_otp_not_found',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    await db
      .update(totpVaultKeys)
      .set({
        useCount: sql`${totpVaultKeys.useCount} + 1`,
        lastUsedAt: new Date(),
      })
      .where(eq(totpVaultKeys.id, found.key.id));
    found.key.useCount += 1;

    await logVaultAudit({
      actorTelegramId: actorId,
      keyId: found.key.id,
      action: 'otp_generated',
      detail: `Generated OTP via /otp for ${found.key.issuer}.`,
    });

    const payload = buildLiveOtpCardPayload(found);
    const res = await sendTelegramMessage({
      chatId: params.msg.chat.id,
      text: payload.text,
      replyToMessageId: params.msg.message_id,
      replyMarkup: payload.replyMarkup,
    });
    return {
      handled: true,
      reason: '2fa_otp_generated',
      replyMessageId: res.ok ? res.messageId : undefined,
    };
  }

  if (cmd === 'share2fa') {
    const tokens = args.split(/\s+/).filter(Boolean);
    if (tokens.length < 2) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'security',
          headerLabel: VAULT_HEADER,
          title: 'SHARE A 2FA KEY',
          lines: [
            '❖ Syntax: <code>/share2fa &lt;key_id_or_name&gt; &lt;@username_or_tg_id&gt; [otp_only|view_details]</code>',
            '❖ <code>otp_only</code> (default): Recipient generates live OTP codes without seeing raw secret.',
            '❖ <code>view_details</code>: Recipient can also view key parameters.',
          ],
        }),
      });
      return {
        handled: true,
        reason: '2fa_share_usage',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    const [selector, targetRaw, permRaw] = tokens;
    const owned = await findAccessibleKeyBySelector(actorId, selector, true);
    if (!owned) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'error',
          headerLabel: VAULT_HEADER,
          title: 'OWNED KEY NOT FOUND',
          lines: [`❖ You do not own an active 2FA key matching "<code>${escapeReplyHtml(selector)}</code>".`],
        }),
      });
      return {
        handled: true,
        reason: '2fa_share_key_missing',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    const target = await resolveShareTargetUser(targetRaw);
    if (!target) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'error',
          headerLabel: VAULT_HEADER,
          title: 'RECIPIENT NOT FOUND',
          lines: [
            `❖ Could not resolve "<code>${escapeReplyHtml(targetRaw)}</code>".`,
            '❖ Provide their numeric Telegram User ID (example: <code>123456789</code>) or ask them to start the bot first.',
          ],
        }),
      });
      return {
        handled: true,
        reason: '2fa_share_target_missing',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    if (target.telegramUserId === actorId) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'error',
          headerLabel: VAULT_HEADER,
          title: 'CANNOT SHARE WITH SELF',
          lines: ['❖ You already own this 2FA key.'],
        }),
      });
      return {
        handled: true,
        reason: '2fa_share_self',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    const permission = permRaw?.toLowerCase() === 'view_details' ? 'view_details' : 'otp_only';
    await db
      .insert(totpVaultShares)
      .values({
        keyId: owned.key.id,
        ownerTelegramId: actorId,
        sharedWithTelegramId: target.telegramUserId,
        sharedWithUsername: target.username,
        permission,
        isActive: true,
      })
      .onConflictDoUpdate({
        target: [totpVaultShares.keyId, totpVaultShares.sharedWithTelegramId],
        set: {
          sharedWithUsername: target.username,
          permission,
          isActive: true,
          updatedAt: new Date(),
        },
      });

    await logVaultAudit({
      actorTelegramId: actorId,
      keyId: owned.key.id,
      action: 'share_granted',
      detail: `Shared ${owned.key.issuer} (#${owned.key.id}) with ${target.telegramUserId} (${permission}).`,
    });

    // Best-effort DM notification to recipient (ignore if recipient hasn't started DM)
    void sendTelegramMessage({
      chatId: target.telegramUserId,
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: VAULT_HEADER,
        title: 'NEW SHARED 2FA KEY RECEIVED',
        statusBadge: permission.toUpperCase(),
        lines: [
          `❖ Service: <b>${escapeReplyHtml(owned.key.issuer)}</b> (#${owned.key.id})`,
          owned.key.accountLabel ? `❖ Account: <b>${escapeReplyHtml(owned.key.accountLabel)}</b>` : null,
          `❖ Shared By: <code>${escapeReplyHtml(actorId)}</code>`,
          `❖ Generate OTP: <code>/otp ${owned.key.id}</code>`,
        ],
      }),
      replyMarkup: {
        inline_keyboard: [[{ text: '🔄 Generate OTP Now', callback_data: `2fa:otp:${owned.key.id}` }]],
      },
    }).catch(() => undefined);

    const shareView = await renderKeySharesPayload(actorId, owned.key.id);
    const res = await sendTelegramMessage({
      chatId: params.msg.chat.id,
      replyToMessageId: params.msg.message_id,
      text:
        shareView?.text ||
        formatKawaiiCard({
          theme: 'security',
          headerLabel: VAULT_HEADER,
          title: 'KEY SHARED SUCCESSFULLY',
          lines: [
            `❖ Key: <b>${escapeReplyHtml(owned.key.issuer)}</b> (#${owned.key.id})`,
            `❖ Recipient: <b>${escapeReplyHtml(target.displayName)}</b> (<code>${escapeReplyHtml(target.telegramUserId)}</code>)`,
            `❖ Access Mode: <code>${permission}</code>`,
          ],
        }),
      replyMarkup: shareView?.replyMarkup,
    });
    return {
      handled: true,
      reason: '2fa_share_granted',
      replyMessageId: res.ok ? res.messageId : undefined,
    };
  }

  if (cmd === 'revoke2fa') {
    const tokens = args.split(/\s+/).filter(Boolean);
    if (tokens.length < 2) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'security',
          headerLabel: VAULT_HEADER,
          title: 'REVOKE SHARED 2FA ACCESS',
          lines: [
            '❖ Syntax: <code>/revoke2fa &lt;key_id_or_name&gt; &lt;@username_or_id|all&gt;</code>',
          ],
        }),
      });
      return {
        handled: true,
        reason: '2fa_revoke_usage',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    const [selector, targetRaw] = tokens;
    const owned = await findAccessibleKeyBySelector(actorId, selector, true);
    if (!owned) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'error',
          headerLabel: VAULT_HEADER,
          title: 'OWNED KEY NOT FOUND',
          lines: [`❖ No owned key matched "<code>${escapeReplyHtml(selector)}</code>".`],
        }),
      });
      return {
        handled: true,
        reason: '2fa_revoke_missing',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    let revokedCount = 0;
    if (targetRaw.toLowerCase() === 'all') {
      const updated = await db
        .update(totpVaultShares)
        .set({ isActive: false, updatedAt: new Date() })
        .where(
          and(
            eq(totpVaultShares.keyId, owned.key.id),
            eq(totpVaultShares.ownerTelegramId, actorId),
            eq(totpVaultShares.isActive, true)
          )
        )
        .returning({ id: totpVaultShares.id });
      revokedCount = updated.length;
    } else {
      const cleanHandle = targetRaw.replace(/^@/, '').trim();
      const target = await resolveShareTargetUser(targetRaw);
      const matchCond = target
        ? or(
            eq(totpVaultShares.sharedWithTelegramId, target.telegramUserId),
            ilike(totpVaultShares.sharedWithUsername, cleanHandle)
          )
        : or(
            eq(totpVaultShares.sharedWithTelegramId, cleanHandle),
            ilike(totpVaultShares.sharedWithUsername, cleanHandle)
          );
      const updated = await db
        .update(totpVaultShares)
        .set({ isActive: false, updatedAt: new Date() })
        .where(
          and(
            eq(totpVaultShares.keyId, owned.key.id),
            eq(totpVaultShares.ownerTelegramId, actorId),
            eq(totpVaultShares.isActive, true),
            matchCond
          )
        )
        .returning({ id: totpVaultShares.id });
      revokedCount = updated.length;
    }

    if (revokedCount > 0) {
      await logVaultAudit({
        actorTelegramId: actorId,
        keyId: owned.key.id,
        action: 'share_revoked',
        detail: `Revoked ${revokedCount} share(s) on ${owned.key.issuer} (#${owned.key.id}).`,
      });
    }

    const res = await sendTelegramMessage({
      chatId: params.msg.chat.id,
      replyToMessageId: params.msg.message_id,
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: VAULT_HEADER,
        title: revokedCount > 0 ? 'SHARE ACCESS REVOKED' : 'NO ACTIVE SHARE FOUND',
        lines: [
          `❖ Key: <b>${escapeReplyHtml(owned.key.issuer)}</b> (#${owned.key.id})`,
          `❖ Target: <code>${escapeReplyHtml(targetRaw)}</code>`,
          `❖ Revoked Grants: <b>${revokedCount}</b>`,
        ],
      }),
    });
    return {
      handled: true,
      reason: '2fa_share_revoked',
      replyMessageId: res.ok ? res.messageId : undefined,
    };
  }

  if (cmd === '2fadel') {
    const tokens = args.split(/\s+/).filter(Boolean);
    const selector = tokens[0] || '';
    const forceConfirm = tokens[1]?.toLowerCase() === 'confirm' || tokens[1]?.toLowerCase() === 'yes';

    if (!selector) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'security',
          headerLabel: VAULT_HEADER,
          title: 'DELETE A 2FA KEY',
          lines: [
            '❖ Usage: <code>/2fadel &lt;key_id_or_name&gt;</code>',
            '❖ Example: <code>/2fadel 4</code> or <code>/2fadel GitHub</code>',
          ],
        }),
      });
      return {
        handled: true,
        reason: '2fa_del_usage',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    const owned = await findAccessibleKeyBySelector(actorId, selector, true);
    if (!owned) {
      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'error',
          headerLabel: VAULT_HEADER,
          title: 'OWNED KEY NOT FOUND',
          lines: [`❖ No owned key matched "<code>${escapeReplyHtml(selector)}</code>".`],
        }),
      });
      return {
        handled: true,
        reason: '2fa_del_missing',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    if (forceConfirm) {
      await db
        .update(totpVaultKeys)
        .set({ isDeleted: true, updatedAt: new Date() })
        .where(and(eq(totpVaultKeys.id, owned.key.id), eq(totpVaultKeys.ownerTelegramId, actorId)));
      await db
        .update(totpVaultShares)
        .set({ isActive: false, updatedAt: new Date() })
        .where(eq(totpVaultShares.keyId, owned.key.id));
      await logVaultAudit({
        actorTelegramId: actorId,
        keyId: owned.key.id,
        action: 'key_deleted',
        detail: `Deleted 2FA key ${owned.key.issuer} (#${owned.key.id}).`,
      });

      const res = await sendTelegramMessage({
        chatId: params.msg.chat.id,
        replyToMessageId: params.msg.message_id,
        text: formatKawaiiCard({
          theme: 'security',
          headerLabel: VAULT_HEADER,
          title: '2FA KEY REMOVED',
          lines: [
            `❖ Removed: <b>${escapeReplyHtml(owned.key.issuer)}</b> (#${owned.key.id})`,
            '❖ Active shares on this key have also been deactivated.',
          ],
        }),
        replyMarkup: {
          inline_keyboard: [[{ text: '🔑 Back to Keys', callback_data: '2fa:keys:1' }]],
        },
      });
      return {
        handled: true,
        reason: '2fa_key_deleted',
        replyMessageId: res.ok ? res.messageId : undefined,
      };
    }

    const res = await sendTelegramMessage({
      chatId: params.msg.chat.id,
      replyToMessageId: params.msg.message_id,
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: VAULT_HEADER,
        title: `CONFIRM DELETE — ${owned.key.issuer}`,
        statusBadge: `KEY #${owned.key.id}`,
        lines: [
          owned.key.accountLabel ? `❖ Account: <b>${escapeReplyHtml(owned.key.accountLabel)}</b>` : null,
          '❖ Deleting this key removes it from your Vault and disables all shared access.',
          '❖ Confirm below to remove permanently.',
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🗑️ Confirm Delete', callback_data: `2fa:delconfirm:${owned.key.id}` },
            { text: '« Cancel', callback_data: `2fa:key:${owned.key.id}` },
          ],
        ],
      },
    });
    return {
      handled: true,
      reason: '2fa_del_confirm_prompt',
      replyMessageId: res.ok ? res.messageId : undefined,
    };
  }

  return { handled: false, reason: 'not_totp_command' };
}

export async function handleTotpVaultCallbackQuery(
  query: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = String(query.data || '');
  if (!data.startsWith('2fa:')) {
    return { handled: false, reason: 'not_2fa_callback' };
  }

  const chatId = query.message?.chat.id;
  const messageId = query.message?.message_id;
  const chatType = query.message?.chat.type || 'private';
  if (!chatId || !messageId) {
    await answerTelegramCallbackQuery(query.id, 'Session expired.', false);
    return { handled: true, reason: '2fa_cb_missing_msg' };
  }

  if (chatType !== 'private') {
    await answerTelegramCallbackQuery(
      query.id,
      'Open Private Bot DM to view or manage 2FA keys safely.',
      true
    );
    return { handled: true, reason: '2fa_cb_group_blocked' };
  }

  await upsertVaultUserFromTelegram(query.from);
  const actorId = String(query.from.id);
  const [, action, arg1, arg2] = data.split(':');

  if (action === 'close') {
    await deleteTelegramMessage({ chatId, messageId }).catch(() => undefined);
    await answerTelegramCallbackQuery(query.id, 'Vault panel closed.');
    return { handled: true, reason: '2fa_cb_close' };
  }

  if (action === 'hub') {
    const hub = await renderVaultHubPayload(actorId);
    await editTelegramMessageText({
      chatId,
      messageId,
      text: hub.text,
      replyMarkup: hub.replyMarkup,
    }).catch(() => undefined);
    await answerTelegramCallbackQuery(query.id);
    return { handled: true, reason: '2fa_cb_hub' };
  }

  if (action === 'keys') {
    const page = Math.max(1, Number(arg1) || 1);
    const view = await renderVaultKeysListPayload(actorId, page);
    await editTelegramMessageText({
      chatId,
      messageId,
      text: view.text,
      replyMarkup: view.replyMarkup,
    }).catch(() => undefined);
    await answerTelegramCallbackQuery(query.id);
    return { handled: true, reason: '2fa_cb_keys' };
  }

  if (action === 'key' || action === 'otp') {
    const keyId = Number(arg1);
    const found = await findAccessibleKeyBySelector(actorId, String(keyId), false);
    if (!found) {
      await answerTelegramCallbackQuery(
        query.id,
        '2FA key no longer exists or access was revoked.',
        true
      );
      return { handled: true, reason: '2fa_cb_key_missing' };
    }
    if (action === 'otp') {
      await db
        .update(totpVaultKeys)
        .set({ useCount: sql`${totpVaultKeys.useCount} + 1`, lastUsedAt: new Date() })
        .where(eq(totpVaultKeys.id, found.key.id));
      found.key.useCount += 1;
    }
    const payload = buildLiveOtpCardPayload(found);
    await editTelegramMessageText({
      chatId,
      messageId,
      text: payload.text,
      replyMarkup: payload.replyMarkup,
    }).catch(() => undefined);
    await answerTelegramCallbackQuery(query.id, action === 'otp' ? 'OTP refreshed!' : undefined);
    return { handled: true, reason: `2fa_cb_${action}` };
  }

  if (action === 'qr') {
    const keyId = Number(arg1);
    const found = await findAccessibleKeyBySelector(actorId, String(keyId), true);
    if (!found) {
      await answerTelegramCallbackQuery(
        query.id,
        'Only the key owner can export backup QR codes.',
        true
      );
      return { handled: true, reason: '2fa_cb_qr_denied' };
    }
    const secret = decryptTotpSecret(found.key.encryptedSecret);
    const uri = buildOtpAuthUri({
      issuer: found.key.issuer,
      accountLabel: found.key.accountLabel,
      secret,
      digits: found.key.digits,
      period: found.key.period,
      algorithm: found.key.algorithm,
    });
    const png = await generateQrPngBuffer(uri);
    await sendTelegramPhoto({
      chatId,
      photoBuffer: png,
      filename: `krish-2fa-backup-${found.key.id}.png`,
      caption: formatKawaiiCard({
        theme: 'security',
        headerLabel: VAULT_HEADER,
        title: `BACKUP QR — ${found.key.issuer}`,
        lines: [
          found.key.accountLabel ? `❖ Account: <b>${escapeReplyHtml(found.key.accountLabel)}</b>` : null,
          '❖ Scan with any standard TOTP app or keep stored safely offline.',
        ],
      }),
    });
    await logVaultAudit({
      actorTelegramId: actorId,
      keyId: found.key.id,
      action: 'qr_exported',
      detail: `Exported backup QR PNG for ${found.key.issuer} (#${found.key.id}).`,
    });
    await answerTelegramCallbackQuery(query.id, 'Backup QR sent!');
    return { handled: true, reason: '2fa_cb_qr_sent' };
  }

  if (action === 'shares') {
    const keyId = Number(arg1);
    const view = await renderKeySharesPayload(actorId, keyId);
    if (!view) {
      await answerTelegramCallbackQuery(query.id, 'Only the key owner can manage sharing.', true);
      return { handled: true, reason: '2fa_cb_shares_denied' };
    }
    await editTelegramMessageText({
      chatId,
      messageId,
      text: view.text,
      replyMarkup: view.replyMarkup,
    }).catch(() => undefined);
    await answerTelegramCallbackQuery(query.id);
    return { handled: true, reason: '2fa_cb_shares' };
  }

  if (action === 'revoke') {
    const shareId = Number(arg1);
    const keyId = Number(arg2);
    await db
      .update(totpVaultShares)
      .set({ isActive: false, updatedAt: new Date() })
      .where(
        and(
          eq(totpVaultShares.id, shareId),
          eq(totpVaultShares.keyId, keyId),
          eq(totpVaultShares.ownerTelegramId, actorId)
        )
      );
    await logVaultAudit({
      actorTelegramId: actorId,
      keyId,
      action: 'share_revoked',
      detail: `Revoked share #${shareId} on key #${keyId}.`,
    });
    const view = await renderKeySharesPayload(actorId, keyId);
    if (view) {
      await editTelegramMessageText({
        chatId,
        messageId,
        text: view.text,
        replyMarkup: view.replyMarkup,
      }).catch(() => undefined);
    }
    await answerTelegramCallbackQuery(query.id, 'Access revoked!');
    return { handled: true, reason: '2fa_cb_revoke' };
  }

  if (action === 'delask') {
    const keyId = Number(arg1);
    const found = await findAccessibleKeyBySelector(actorId, String(keyId), true);
    if (!found) {
      await answerTelegramCallbackQuery(query.id, 'Only the key owner can delete this key.', true);
      return { handled: true, reason: '2fa_cb_delask_denied' };
    }
    await editTelegramMessageText({
      chatId,
      messageId,
      text: formatKawaiiCard({
        theme: 'security',
        headerLabel: VAULT_HEADER,
        title: `CONFIRM DELETE — ${found.key.issuer}`,
        statusBadge: `KEY #${found.key.id}`,
        lines: [
          found.key.accountLabel ? `❖ Account: <b>${escapeReplyHtml(found.key.accountLabel)}</b>` : null,
          '❖ Deleting this key removes it from your Vault and revokes all shares.',
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🗑️ Confirm Delete', callback_data: `2fa:delconfirm:${found.key.id}` },
            { text: '« Cancel', callback_data: `2fa:key:${found.key.id}` },
          ],
        ],
      },
    }).catch(() => undefined);
    await answerTelegramCallbackQuery(query.id);
    return { handled: true, reason: '2fa_cb_delask' };
  }

  if (action === 'delconfirm') {
    const keyId = Number(arg1);
    await db
      .update(totpVaultKeys)
      .set({ isDeleted: true, updatedAt: new Date() })
      .where(and(eq(totpVaultKeys.id, keyId), eq(totpVaultKeys.ownerTelegramId, actorId)));
    await db
      .update(totpVaultShares)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(totpVaultShares.keyId, keyId));
    await logVaultAudit({
      actorTelegramId: actorId,
      keyId,
      action: 'key_deleted',
      detail: `Deleted key #${keyId} via inline confirmation.`,
    });

    const view = await renderVaultKeysListPayload(actorId, 1);
    await editTelegramMessageText({
      chatId,
      messageId,
      text: view.text,
      replyMarkup: view.replyMarkup,
    }).catch(() => undefined);
    await answerTelegramCallbackQuery(query.id, 'Key removed from Vault.');
    return { handled: true, reason: '2fa_cb_delconfirm' };
  }

  await answerTelegramCallbackQuery(query.id);
  return { handled: true, reason: '2fa_cb_noop' };
}
