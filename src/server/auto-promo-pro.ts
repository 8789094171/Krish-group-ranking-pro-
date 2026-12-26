import crypto from 'crypto';
import express from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { createPool, db, isTransientPgError } from '../db/index.ts';
import { auditLogs, groups, profiles, systemSettings } from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { type AuthRequest, requireAdmin, requireAuth } from '../middleware/auth.ts';
import { getAllAuthorizedTelegramAdminIds, isAuthorizedTelegramAdmin } from './broadcast.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  getTelegramChatMember,
  getVerifiedBotInfo,
  isPublicHttpsUrl,
  sendTelegramMediaMessage,
  sendTelegramMessage,
} from './telegram.ts';
import type { TelegramCallbackQuery } from './broadcast-commands.ts';
import { generateContentWithFallback } from './ai-telemetry.ts';

// ============================================================
// KRISH GROUP RANKING PRO — REAL AUTO PROMOTION PRO ENGINE
// Zero fake counts, real Cloud SQL persistence, real Telegram API
// ============================================================

const SETTING_CONFIG_KEY = 'auto_promo_pro_config';
const SETTING_CAMPAIGNS_KEY = 'auto_promo_pro_campaigns';
const SETTING_GROUP_PREFS_KEY = 'auto_promo_pro_group_prefs';
const SETTING_HISTORY_KEY = 'auto_promo_pro_history';
const LEGACY_PROMO_KEY = 'custom_promo_message';

const MAX_HISTORY_RECORDS = 800;
const AUTO_PROMO_LOCK_KEY = 92837461;

export interface AutoPromoButton {
  text: string;
  url: string;
}

export type AutoPromoCampaignStatus =
  | 'draft'
  | 'pending_approval'
  | 'active'
  | 'paused'
  | 'rejected'
  | 'expired';

export interface AutoPromoValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  checkedAt: string;
}

export interface AutoPromoCampaign {
  id: string;
  title: string;
  text: string;
  imageUrl: string | null;
  buttons: AutoPromoButton[];
  categoryFilter: string; // 'all' or group category name
  targetGroupIds: number[]; // empty = all eligible groups matching category
  status: AutoPromoCampaignStatus;
  approvedByOwner: boolean;
  approvedAt: string | null;
  approvedBy: string | null;
  rejectedAt?: string | null;
  rejectedBy?: string | null;
  rejectionReason?: string | null;
  startAt: string | null;
  expiresAt: string | null;
  source: 'manual' | 'ai_draft' | 'telegram' | 'legacy_setpromo';
  legacySourceHash?: string | null;
  validation?: AutoPromoValidationResult;
  createdBy: string;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  pendingCount: number;
  lastSentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutedCampaignStat {
  campaignId: string;
  title: string;
  sent: number;
  failed: number;
  skipped: number;
  pending: number;
}

export type AutoPromoHaltCode =
  | 'none'
  | 'no_campaigns'
  | 'pending_approval'
  | 'all_paused'
  | 'all_rejected'
  | 'future_scheduled'
  | 'all_expired'
  | 'campaign_not_found'
  | 'emergency_stop'
  | 'scheduler_disabled'
  | 'bot_offline'
  | 'cycle_in_flight'
  | 'lock_busy'
  | 'no_eligible_groups';

export interface LegacyMigrationState {
  migratedHash: string | null;
  migratedCampaignId: string | null;
  migratedAt: string | null;
  legacyUpdatedAt?: string | null;
}

export interface AutoPromoConfig {
  enabled: boolean;
  emergencyStop: boolean;
  intervalMinutes: number; // min 15, max 10080
  timezone: string; // IANA e.g. 'Asia/Kolkata'
  quietHoursEnabled: boolean;
  quietStartHour: number; // 0-23
  quietEndHour: number; // 0-23
  minMinutesBetweenSameGroup: number; // min 15
  maxPromosPerGroupPerDay: number; // min 1, max 24
  welcomePromoEnabled: boolean;
  welcomeCampaignId: string | null;
  allowAdminsManageCampaigns: boolean;
  rotationIndex: number;
  legacyMigration?: LegacyMigrationState | null;
  lastRunAt: string | null;
  lastRunSummary: {
    triggeredBy: string;
    sent: number;
    failed: number;
    skipped: number;
    pending: number;
    campaignIds?: string[];
    executedCampaigns?: ExecutedCampaignStat[];
    haltCode?: AutoPromoHaltCode;
    finishedAt: string;
    note?: string;
  } | null;
  nextRunAt: string | null;
  updatedAt: string;
  updatedBy: string;
}

export interface AutoPromoGroupPref {
  promoOptOut: boolean;
  optedOutAt: string | null;
  optedOutBy: string | null;
  permissionOk: boolean | null;
  permissionNote: string | null;
  lastPermissionCheckedAt: string | null;
  lastDeliveredAt: string | null;
  lastMessageHash: string | null;
  dailyCounts: Record<string, number>; // YYYY-MM-DD in config.timezone -> count
}

export type AutoPromoDeliveryStatus = 'sent' | 'failed' | 'skipped' | 'pending';

export interface AutoPromoDeliveryRecord {
  id: string;
  campaignId: string;
  campaignTitle: string;
  groupId: number;
  telegramChatId: string;
  groupTitle: string;
  triggerType: 'scheduled' | 'manual' | 'welcome' | 'retry';
  status: AutoPromoDeliveryStatus;
  telegramMessageId: number | null;
  errorCode: number | null;
  errorMessage: string | null;
  retryAfterAt: string | null;
  attempt: number;
  messageHash: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EligibleGroupReport {
  id: number;
  telegramChatId: string;
  title: string;
  username: string | null;
  category: string;
  memberCount: number;
  botStatus: string;
  isActive: boolean;
  isVerified: boolean;
  promoOptOut: boolean;
  optedOutAt: string | null;
  optedOutBy: string | null;
  permissionOk: boolean | null;
  permissionNote: string | null;
  lastPermissionCheckedAt: string | null;
  lastDeliveredAt: string | null;
  todayPromoCount: number;
  eligibleNow: boolean;
  eligibilityReason: string;
}

const DEFAULT_CONFIG: AutoPromoConfig = {
  enabled: false,
  emergencyStop: false,
  intervalMinutes: 180,
  timezone: 'Asia/Kolkata',
  quietHoursEnabled: false,
  quietStartHour: 23,
  quietEndHour: 7,
  minMinutesBetweenSameGroup: 120,
  maxPromosPerGroupPerDay: 3,
  welcomePromoEnabled: false,
  welcomeCampaignId: null,
  allowAdminsManageCampaigns: false,
  rotationIndex: 0,
  legacyMigration: null,
  lastRunAt: null,
  lastRunSummary: null,
  nextRunAt: null,
  updatedAt: new Date().toISOString(),
  updatedBy: 'system',
};

let schedulerTimer: NodeJS.Timeout | null = null;
let cycleInFlight = false;
let lastAbortSignal = false;
let legacyMigrationPromise: Promise<{ migrated: boolean; campaign: AutoPromoCampaign | null }> | null = null;
let geminiClient: GoogleGenAI | null = null;
let geminiKeyFingerprint = '';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  if (!geminiClient || geminiKeyFingerprint !== apiKey) {
    geminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    geminiKeyFingerprint = apiKey;
  }
  return geminiClient;
}

function getConfiguredOwnerEmail(): string {
  return (process.env.INITIAL_ADMIN_EMAIL || 'sp.nke21@gmail.com').trim().toLowerCase();
}

export function isWebPlatformOwner(profile: {
  uid?: string;
  email?: string | null;
  role?: string | null;
} | null | undefined): boolean {
  if (!profile) return false;
  const ownerUid = process.env.OWNER_UID?.trim();
  if (ownerUid && profile.uid === ownerUid) return true;
  if (
    profile.role === 'admin' &&
    profile.email &&
    profile.email.trim().toLowerCase() === getConfiguredOwnerEmail()
  ) {
    return true;
  }
  return false;
}

export async function checkTelegramPromoActor(
  userId: number | string | undefined,
  username?: string | null
): Promise<{
  isOwner: boolean;
  isAuthorizedAdmin: boolean;
  actorLabel: string;
}> {
  if (!userId) {
    return { isOwner: false, isAuthorizedAdmin: false, actorLabel: 'Unknown' };
  }
  const uidStr = String(userId).trim();
  const actorLabel = username ? `@${username} (${uidStr})` : `TG:${uidStr}`;

  const envOwnerIds = [
    process.env.BOT_OWNER_ID?.trim(),
    process.env.TELEGRAM_OWNER_ID?.trim(),
  ].filter((x): x is string => Boolean(x && /^\d+$/.test(x)));

  if (envOwnerIds.includes(uidStr)) {
    return { isOwner: true, isAuthorizedAdmin: true, actorLabel };
  }

  // Check if the Owner's web profile email has bound this Telegram user ID
  let ownerProfileBound = false;
  try {
    const ownerEmail = getConfiguredOwnerEmail();
    const ownerRows = await db
      .select({ telegramUserId: profiles.telegramUserId })
      .from(profiles)
      .where(eq(profiles.email, ownerEmail))
      .limit(1);
    const boundTg = ownerRows[0]?.telegramUserId?.trim();
    if (boundTg && /^\d+$/.test(boundTg)) {
      ownerProfileBound = true;
      if (boundTg === uidStr) {
        return { isOwner: true, isAuthorizedAdmin: true, actorLabel };
      }
    }
  } catch {
    // Non-blocking DB lookup
  }

  const adminCheck = await isAuthorizedTelegramAdmin(uidStr, username);
  if (adminCheck.authorized) {
    // If neither envOwnerId nor owner profile TG ID is configured yet, platform admins act as owner fallback
    const fallbackOwner = envOwnerIds.length === 0 && !ownerProfileBound;
    return { isOwner: fallbackOwner, isAuthorizedAdmin: true, actorLabel };
  }

  return { isOwner: false, isAuthorizedAdmin: false, actorLabel };
}

function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function getLocalHourAndDateKey(date: Date, timezone: string): { hour: number; dateKey: string } {
  const safeTz = isValidTimezone(timezone) ? timezone : 'UTC';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const lookup = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const year = lookup('year');
  const month = lookup('month');
  const day = lookup('day');
  let hour = Number(lookup('hour'));
  if (!Number.isFinite(hour) || hour === 24) hour = 0;
  return { hour, dateKey: `${year}-${month}-${day}` };
}

function isWithinQuietHours(config: AutoPromoConfig, now: Date): boolean {
  if (!config.quietHoursEnabled) return false;
  const { hour } = getLocalHourAndDateKey(now, config.timezone);
  const start = config.quietStartHour;
  const end = config.quietEndHour;
  if (start === end) return false;
  if (start < end) {
    return hour >= start && hour < end;
  }
  // Overnight e.g. 23 -> 07
  return hour >= start || hour < end;
}

function getTzWallParts(date: Date, timezone: string) {
  const safeTz = isValidTimezone(timezone) ? timezone : 'UTC';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const lookup = (type: string) => Number(parts.find((p) => p.type === type)?.value || '0');
  const hour = lookup('hour');
  return {
    year: lookup('year'),
    month: lookup('month'),
    day: lookup('day'),
    hour: hour === 24 ? 0 : hour,
    minute: lookup('minute'),
    second: lookup('second'),
  };
}

export function parseCampaignDateInput(
  rawInput: string | null | undefined,
  timezone: string
): { ok: true; iso: string | null } | { ok: false; error: string } {
  if (rawInput == null || !rawInput.trim()) {
    return { ok: true, iso: null };
  }
  const trimmed = rawInput.trim();
  const hasExplicitOffset =
    /[zZ]$|[+-]\d{2}:?\d{2}$|\b(UTC|GMT)\b/i.test(trimmed);
  if (hasExplicitOffset) {
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) {
      return { ok: false, error: `Invalid date/time "${trimmed}".` };
    }
    return { ok: true, iso: new Date(ms).toISOString() };
  }

  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = Number(m[6] || '0');
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
      return { ok: false, error: `Invalid date/time "${trimmed}".` };
    }
    const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
    const safeTz = isValidTimezone(timezone) ? timezone : 'UTC';
    const p1 = getTzWallParts(new Date(utcGuess), safeTz);
    const tzWall1 = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, p1.second);
    let ts = utcGuess - (tzWall1 - utcGuess);
    const p2 = getTzWallParts(new Date(ts), safeTz);
    const tzWall2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second);
    ts = utcGuess - (tzWall2 - ts);
    return { ok: true, iso: new Date(ts).toISOString() };
  }

  const fallbackMs = Date.parse(trimmed);
  if (!Number.isFinite(fallbackMs)) {
    return { ok: false, error: `Invalid date/time "${trimmed}".` };
  }
  return { ok: true, iso: new Date(fallbackMs).toISOString() };
}

function formatTimestampInTimezone(isoOrDate: string | Date, timezone: string): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return String(isoOrDate);
  const safeTz = isValidTimezone(timezone) ? timezone : 'UTC';
  return `${new Intl.DateTimeFormat('en-IN', {
    timeZone: safeTz,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d)} (${safeTz})`;
}

async function withAutoPromoPgLock<T>(
  fn: () => Promise<T>
): Promise<{ acquired: boolean; value?: T }> {
  const pool = createPool();
  let lockClient: import('pg').PoolClient | null = null;
  let lockBroken = false;
  let lockAcquired = false;
  try {
    lockClient = await pool.connect();
    lockClient.setMaxListeners(30);
    lockClient.on('error', () => {
      lockBroken = true;
    });
    const res = await lockClient.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [AUTO_PROMO_LOCK_KEY]
    );
    if (!res.rows[0]?.locked) {
      return { acquired: false };
    }
    lockAcquired = true;
    const value = await fn();
    return { acquired: true, value };
  } catch (err) {
    if (isTransientPgError(err)) {
      console.warn('[AutoPromoPro] PG advisory lock transient error:', (err as Error).message);
    }
    throw err;
  } finally {
    if (lockClient) {
      if (lockAcquired && !lockBroken) {
        try {
          await lockClient.query('SELECT pg_advisory_unlock($1)', [AUTO_PROMO_LOCK_KEY]);
        } catch {
          lockBroken = true;
        }
      }
      lockClient.release(lockBroken);
    }
  }
}

export function isValidTelegramGroupChatId(chatId: string | number | null | undefined): boolean {
  const s = String(chatId ?? '').trim();
  // Telegram group & supergroup chat IDs are strictly negative integers (-100... or -...)
  return /^-\d+$/.test(s);
}

function isValidPromoButtonUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 500) return false;
  if (trimmed.startsWith('tg://')) return /^tg:\/\/[a-z0-9_?=&/%.-]+$/i.test(trimmed);
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    // Block localhost / private network SSRF targets
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^10\.\d+\.\d+\.\d+$/.test(host) ||
      /^192\.168\.\d+\.\d+$/.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host) ||
      /^169\.254\.\d+\.\d+$/.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

const TELEGRAM_ALLOWED_HTML_TAGS = new Set([
  'b',
  'strong',
  'i',
  'em',
  'u',
  'ins',
  's',
  'strike',
  'del',
  'span',
  'tg-spoiler',
  'a',
  'tg-emoji',
  'code',
  'pre',
  'blockquote',
]);

/**
 * Safely prepares plain-text or partially formatted legacy templates for Telegram HTML parseMode:
 * - Preserves valid Telegram HTML tags (<b>, <i>, <a>, <code>, <pre>, <blockquote>, etc.)
 * - Escapes stray '&' (not part of an HTML entity) and stray '<' that aren't valid Telegram tags
 */
export function sanitizeLegacyTemplateForTelegramHtml(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Temporarily protect valid Telegram HTML opening/closing tags
  const placeholders: string[] = [];
  const tagRegex = /<(\/?)([a-z][a-z0-9-]*)(\s[^<>]*)?>/gi;
  const protectedStr = trimmed.replace(tagRegex, (match, slash: string, tagName: string, attrs: string | undefined) => {
    const lower = tagName.toLowerCase();
    if (!TELEGRAM_ALLOWED_HTML_TAGS.has(lower)) {
      return match;
    }
    // Reject unsafe event handlers or javascript: hrefs
    const attrStr = attrs || '';
    if (/\bon[a-z]+\s*=/i.test(attrStr) || /javascript\s*:/i.test(attrStr)) {
      return match;
    }
    const idx = placeholders.push(match) - 1;
    return `\u0000TG_TAG_${idx}\u0000`;
  });

  // Escape stray ampersands, <, > outside protected valid Telegram tags
  const escaped = protectedStr
    .replace(/&(?!amp;|lt;|gt;|quot;|#\d+;|#x[0-9a-f]+;)/gi, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  return stripLoneSurrogates(
    escaped.replace(/\u0000TG_TAG_(\d+)\u0000/g, (_m, i) => placeholders[Number(i)] || '')
  );
}

export function validateTelegramHtmlMarkup(text: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  // Check for unsafe script/iframe/event handler injections
  if (/<script\b|<iframe\b|javascript\s*:/i.test(text)) {
    errors.push('Message contains disallowed script/unsafe HTML markup.');
  }

  // Validate tag nesting & balance for Telegram HTML parse mode
  const stack: string[] = [];
  const tagRegex = /<(\/?)([a-z][a-z0-9-]*)(\s[^<>]*)?>/gi;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(text)) !== null) {
    const isClosing = match[1] === '/';
    const tag = match[2].toLowerCase();
    const attrs = match[3] || '';
    if (!TELEGRAM_ALLOWED_HTML_TAGS.has(tag)) {
      errors.push(`Unsupported Telegram HTML tag <${isClosing ? '/' : ''}${tag}>. Escape it as &lt;${tag}&gt; or use supported tags (b, i, u, s, code, pre, a, blockquote).`);
      continue;
    }
    if (!isClosing && tag === 'a') {
      const hrefMatch = attrs.match(/href\s*=\s*["']([^"']+)["']/i);
      if (!hrefMatch || !isValidPromoButtonUrl(hrefMatch[1])) {
        errors.push('Anchor tag <a> must have a valid public https://, http://, or tg:// href URL.');
      }
    }
    if (!isClosing) {
      stack.push(tag);
    } else {
      const top = stack.pop();
      if (top !== tag) {
        errors.push(`Mismatched Telegram HTML closing tag </${tag}>${top ? ` (expected </${top}>)` : ''}.`);
      }
    }
  }
  if (stack.length > 0) {
    errors.push(`Unclosed Telegram HTML tag(s): ${stack.map((t) => `<${t}>`).join(', ')}.`);
  }

  // Warn about bare unescaped ampersands (Telegram HTML accepts some, rejects others)
  if (/&(?!amp;|lt;|gt;|quot;|#\d+;|#x[0-9a-f]+;)/i.test(text)) {
    warnings.push('Contains bare "&" character; using "&amp;" is safer in Telegram HTML.');
  }

  return { errors, warnings };
}

export function validateAutoPromoCampaignInput(
  input: {
    title?: string | null;
    text?: string | null;
    imageUrl?: string | null;
    buttons?: AutoPromoButton[];
    startAt?: string | null;
    expiresAt?: string | null;
    targetGroupIds?: number[];
  },
  timezone = 'Asia/Kolkata'
): AutoPromoValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const title = (input.title || '').trim();
  const text = (input.text || '').trim();
  const imageUrl = (input.imageUrl || '').trim();

  if (title.length < 2 || title.length > 120) {
    errors.push('Campaign title must be between 2 and 120 characters.');
  }
  if (text.length < 4) {
    errors.push('Campaign message must be at least 4 characters.');
  }
  if (imageUrl) {
    if (!isPublicHttpsUrl(imageUrl)) {
      errors.push('Image URL must be a valid public HTTPS URL.');
    }
    if (text.length > 1000) {
      errors.push('Caption for image campaigns must be <= 1000 characters (Telegram limit).');
    }
  } else if (text.length > 3800) {
    errors.push('Campaign message must be <= 3800 characters.');
  }

  if (text.length >= 4) {
    const htmlCheck = validateTelegramHtmlMarkup(text);
    errors.push(...htmlCheck.errors);
    warnings.push(...htmlCheck.warnings);
  }

  const buttons = Array.isArray(input.buttons) ? input.buttons : [];
  if (buttons.length > 6) {
    warnings.push('Only up to 6 inline buttons are supported; extra buttons will be omitted.');
  }
  for (const btn of buttons.slice(0, 6)) {
    const bText = (btn.text || '').trim();
    const bUrl = (btn.url || '').trim();
    if (!bText && !bUrl) continue;
    if (!bText || bText.length > 64) {
      errors.push('Inline button label must be 1-64 characters.');
    }
    if (!isValidPromoButtonUrl(bUrl)) {
      errors.push(`Invalid button URL "${bUrl}". Use public https://, http://, or tg://.`);
    }
  }

  let startIso: string | null = null;
  let expiresIso: string | null = null;
  if (input.startAt) {
    const pStart = parseCampaignDateInput(input.startAt, timezone);
    if (!pStart.ok) errors.push(`Start time error: ${pStart.error}`);
    else startIso = pStart.iso;
  }
  if (input.expiresAt) {
    const pExp = parseCampaignDateInput(input.expiresAt, timezone);
    if (!pExp.ok) errors.push(`Expiry time error: ${pExp.error}`);
    else expiresIso = pExp.iso;
  }
  if (startIso && expiresIso && Date.parse(expiresIso) <= Date.parse(startIso)) {
    errors.push('Expiry time must be after start time.');
  }
  if (expiresIso && Date.parse(expiresIso) <= Date.now()) {
    warnings.push('Expiry time is already in the past.');
  }
  if (startIso && Date.parse(startIso) > Date.now()) {
    warnings.push(`Scheduled to start in the future (${formatTimestampInTimezone(startIso, timezone)}).`);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    checkedAt: new Date().toISOString(),
  };
}

function computeLegacyTemplateHash(text: string): string {
  return crypto.createHash('sha256').update(text.trim()).digest('hex').slice(0, 32);
}

function stripLoneSurrogates(str: string): string {
  // Replace any unpaired UTF-16 high/low surrogate code units so PostgreSQL JSONB always receives valid Unicode
  return str.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    ''
  );
}

function sliceUnicodeSafe(str: string, maxCodePoints: number): string {
  return stripLoneSurrogates(Array.from(str).slice(0, maxCodePoints).join(''));
}

function deriveLegacyCampaignTitle(rawText: string): string {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) =>
      stripLoneSurrogates(
        l
          .replace(/<[^>]+>/g, '')
          .replace(/[╔╗╚╝═━─│✦✨🌟⭐💎🔥🎉🤝💬🎮🚫💚]/gu, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      )
    )
    .filter((l) => l.length >= 4 && !/^https?:\/\//i.test(l));
  const firstMeaningful = lines.find((l) => !/^welcome$/i.test(l)) || lines[0] || 'Saved /setpromo Template';
  const cleaned = sliceUnicodeSafe(firstMeaningful, 64).trim();
  return sliceUnicodeSafe(`Legacy /setpromo — ${cleaned}`, 110);
}

function computeContentHash(campaign: Pick<AutoPromoCampaign, 'id' | 'text' | 'imageUrl'>): string {
  const norm = `${campaign.id}|${campaign.text.trim()}|${campaign.imageUrl || ''}`;
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 24);
}

// ============================================================
// SystemSettings Persistence Helpers
// ============================================================

async function readSetting<T>(key: string, fallback: T): Promise<T> {
  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, key))
      .limit(1);
    if (rows.length === 0 || rows[0].settingValue == null) return fallback;
    return rows[0].settingValue as T;
  } catch {
    return fallback;
  }
}

async function writeSetting(key: string, value: unknown, updatedByUid?: string | null): Promise<void> {
  const now = new Date();
  let safeUid: string | null = updatedByUid?.trim() || null;
  if (safeUid) {
    try {
      const existing = await db
        .select({ uid: profiles.uid })
        .from(profiles)
        .where(eq(profiles.uid, safeUid))
        .limit(1);
      if (existing.length === 0) safeUid = null;
    } catch {
      safeUid = null;
    }
  }
  await db
    .insert(systemSettings)
    .values({
      settingKey: key,
      settingValue: value as Record<string, unknown>,
      updatedByUid: safeUid,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: systemSettings.settingKey,
      set: {
        settingValue: value as Record<string, unknown>,
        updatedByUid: safeUid,
        updatedAt: now,
      },
    });
}

async function syncLegacyPromoEnabledFlag(enabled: boolean, actorLabel?: string): Promise<void> {
  try {
    const existing = await readSetting<Record<string, unknown> | null>(LEGACY_PROMO_KEY, null);
    if (existing && typeof existing === 'object') {
      await writeSetting(LEGACY_PROMO_KEY, {
        ...existing,
        enabled,
        updatedAt: new Date().toISOString(),
        updatedBy: actorLabel || existing.updatedBy || 'Owner',
      });
    }
  } catch {
    // Non-blocking sync with legacy /promo flag
  }
}

export async function getAutoPromoConfig(): Promise<AutoPromoConfig> {
  const raw = await readSetting<Partial<AutoPromoConfig>>(SETTING_CONFIG_KEY, {});
  const intervalMinutes = Math.max(15, Math.min(10080, Number(raw.intervalMinutes) || DEFAULT_CONFIG.intervalMinutes));
  const timezone = raw.timezone && isValidTimezone(raw.timezone) ? raw.timezone : DEFAULT_CONFIG.timezone;
  return {
    ...DEFAULT_CONFIG,
    ...raw,
    intervalMinutes,
    timezone,
    quietStartHour: Math.max(0, Math.min(23, Number(raw.quietStartHour ?? DEFAULT_CONFIG.quietStartHour))),
    quietEndHour: Math.max(0, Math.min(23, Number(raw.quietEndHour ?? DEFAULT_CONFIG.quietEndHour))),
    minMinutesBetweenSameGroup: Math.max(
      15,
      Math.min(10080, Number(raw.minMinutesBetweenSameGroup ?? DEFAULT_CONFIG.minMinutesBetweenSameGroup))
    ),
    maxPromosPerGroupPerDay: Math.max(
      1,
      Math.min(24, Number(raw.maxPromosPerGroupPerDay ?? DEFAULT_CONFIG.maxPromosPerGroupPerDay))
    ),
    rotationIndex: Math.max(0, Number(raw.rotationIndex ?? 0)),
  };
}

export async function saveAutoPromoConfig(
  patch: Partial<AutoPromoConfig>,
  actor: { uid?: string | null; label: string }
): Promise<AutoPromoConfig> {
  const current = await getAutoPromoConfig();
  const next: AutoPromoConfig = {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString(),
    updatedBy: actor.label,
  };
  if (next.enabled && !next.emergencyStop && !next.nextRunAt) {
    next.nextRunAt = new Date(Date.now() + next.intervalMinutes * 60_000).toISOString();
  }
  if (!next.enabled || next.emergencyStop) {
    next.nextRunAt = null;
  }
  await writeSetting(SETTING_CONFIG_KEY, next, actor.uid);
  return next;
}

async function readRawAutoPromoCampaigns(): Promise<AutoPromoCampaign[]> {
  const raw = await readSetting<AutoPromoCampaign[]>(SETTING_CAMPAIGNS_KEY, []);
  if (!Array.isArray(raw)) return [];
  const nowMs = Date.now();
  let mutated = false;
  const normalized = raw.map((c) => {
    let status = c.status;
    if (
      c.expiresAt &&
      Number.isFinite(Date.parse(c.expiresAt)) &&
      Date.parse(c.expiresAt) <= nowMs &&
      status !== 'expired'
    ) {
      status = 'expired';
      mutated = true;
    }
    return {
      ...c,
      buttons: Array.isArray(c.buttons) ? c.buttons : [],
      targetGroupIds: Array.isArray(c.targetGroupIds) ? c.targetGroupIds : [],
      categoryFilter: c.categoryFilter || 'all',
      status,
      sentCount: Number(c.sentCount || 0),
      failedCount: Number(c.failedCount || 0),
      skippedCount: Number(c.skippedCount || 0),
      pendingCount: Number(c.pendingCount || 0),
    };
  });
  if (mutated) {
    await writeSetting(SETTING_CAMPAIGNS_KEY, normalized);
  }
  return normalized;
}

export async function listAutoPromoCampaigns(options?: { skipAutoMigrate?: boolean }): Promise<AutoPromoCampaign[]> {
  if (!options?.skipAutoMigrate) {
    await ensureLegacyPromoMigrated({ trigger: 'auto_read' }).catch((err) => {
      console.warn('[AutoPromoPro] Legacy auto-migration check error:', err);
    });
  }
  return readRawAutoPromoCampaigns();
}

async function saveCampaignsList(campaigns: AutoPromoCampaign[], uid?: string | null): Promise<void> {
  await writeSetting(SETTING_CAMPAIGNS_KEY, campaigns, uid);
}

export async function getGroupPrefsMap(): Promise<Record<string, AutoPromoGroupPref>> {
  const raw = await readSetting<Record<string, AutoPromoGroupPref>>(SETTING_GROUP_PREFS_KEY, {});
  return raw && typeof raw === 'object' ? raw : {};
}

async function saveGroupPrefsMap(map: Record<string, AutoPromoGroupPref>, uid?: string | null): Promise<void> {
  await writeSetting(SETTING_GROUP_PREFS_KEY, map, uid);
}

export async function getDeliveryHistory(): Promise<AutoPromoDeliveryRecord[]> {
  const raw = await readSetting<AutoPromoDeliveryRecord[]>(SETTING_HISTORY_KEY, []);
  return Array.isArray(raw) ? raw : [];
}

async function appendOrUpdateHistoryRecords(records: AutoPromoDeliveryRecord[]): Promise<void> {
  if (records.length === 0) return;
  const current = await getDeliveryHistory();
  const byId = new Map<string, AutoPromoDeliveryRecord>();
  for (const r of records) byId.set(r.id, r);
  const merged = [...records, ...current.filter((c) => !byId.has(c.id))].slice(0, MAX_HISTORY_RECORDS);
  await writeSetting(SETTING_HISTORY_KEY, merged);
}

// ============================================================
// Campaign CRUD, Validation, Legacy Auto-Migration & Approval
// ============================================================

export interface CampaignInputPayload {
  title: string;
  text: string;
  imageUrl?: string | null;
  buttons?: AutoPromoButton[];
  categoryFilter?: string;
  targetGroupIds?: number[];
  startAt?: string | null;
  expiresAt?: string | null;
  source?: 'manual' | 'ai_draft' | 'telegram' | 'legacy_setpromo';
  legacySourceHash?: string | null;
  approveAndActivate?: boolean;
}

export interface AutoPromoDiagnostics {
  eligibleCount: number;
  totalCampaigns: number;
  pendingApprovalCount: number;
  pendingApprovalIds: string[];
  futureScheduledCount: number;
  pausedCount: number;
  pausedIds: string[];
  rejectedCount: number;
  expiredCount: number;
  earliestFutureStartAt: string | null;
  hasLegacyPromoTemplate: boolean;
  legacyPromoPreview: string | null;
  legacyMigratedCampaignId: string | null;
  haltCode: AutoPromoHaltCode;
  haltReason: string | null;
  actionableHint: string | null;
}

async function getLegacyPromoTemplateSummary(): Promise<{
  hasTemplate: boolean;
  text: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  hash: string | null;
}> {
  const raw = await readSetting<{
    text?: unknown;
    enabled?: unknown;
    updatedAt?: unknown;
    updatedBy?: unknown;
  } | null>(LEGACY_PROMO_KEY, null);
  const text = typeof raw?.text === 'string' ? raw.text.trim() : '';
  if (!text) {
    return { hasTemplate: false, text: null, updatedAt: null, updatedBy: null, hash: null };
  }
  return {
    hasTemplate: true,
    text,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
    updatedBy: typeof raw?.updatedBy === 'string' ? raw.updatedBy : null,
    hash: computeLegacyTemplateHash(text),
  };
}

/**
 * Automatically migrates a saved legacy /setpromo template (custom_promo_message) into a
 * validated Auto Promotion Pro campaign (pending_approval) ONCE per template hash,
 * preserving custom_promo_message and all existing campaign history untouched.
 */
export async function ensureLegacyPromoMigrated(options?: {
  trigger?: string;
  actorUid?: string | null;
  actorLabel?: string;
}): Promise<{ migrated: boolean; campaign: AutoPromoCampaign | null }> {
  if (legacyMigrationPromise) {
    return legacyMigrationPromise;
  }

  legacyMigrationPromise = (async () => {
    const legacy = await getLegacyPromoTemplateSummary();
    if (!legacy.hasTemplate || !legacy.text || !legacy.hash) {
      return { migrated: false, campaign: null };
    }

    const [config, existingList] = await Promise.all([
      getAutoPromoConfig(),
      readRawAutoPromoCampaigns(),
    ]);

    // Check if this exact legacy template hash already exists in campaigns
    const alreadyInList = existingList.find((c) => c.legacySourceHash === legacy.hash);
    if (alreadyInList) {
      if (config.legacyMigration?.migratedHash !== legacy.hash || config.legacyMigration?.migratedCampaignId !== alreadyInList.id) {
        await saveAutoPromoConfig(
          {
            legacyMigration: {
              migratedHash: legacy.hash,
              migratedCampaignId: alreadyInList.id,
              migratedAt: alreadyInList.createdAt,
              legacyUpdatedAt: legacy.updatedAt,
            },
          },
          { uid: options?.actorUid, label: options?.actorLabel || 'system:legacy_migration' }
        ).catch(() => {});
      }
      return { migrated: false, campaign: alreadyInList };
    }

    // If this exact hash was previously migrated and intentionally deleted by admin, don't auto-resurrect
    if (config.legacyMigration?.migratedHash === legacy.hash) {
      return { migrated: false, campaign: null };
    }

    const sanitizedText = sanitizeLegacyTemplateForTelegramHtml(legacy.text).slice(0, 3800);
    const title = deriveLegacyCampaignTitle(legacy.text);
    const validation = validateAutoPromoCampaignInput(
      { title, text: sanitizedText },
      config.timezone
    );

    const nowIso = new Date().toISOString();
    const migratedCampaign: AutoPromoCampaign = {
      id: `ap_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      title,
      text: sanitizedText,
      imageUrl: null,
      buttons: [],
      categoryFilter: 'all',
      targetGroupIds: [],
      status: 'pending_approval',
      approvedByOwner: false,
      approvedAt: null,
      approvedBy: null,
      rejectedAt: null,
      rejectedBy: null,
      rejectionReason: null,
      startAt: null,
      expiresAt: null,
      source: 'legacy_setpromo',
      legacySourceHash: legacy.hash,
      validation,
      createdBy: legacy.updatedBy || options?.actorLabel || 'Legacy /setpromo',
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      pendingCount: 0,
      lastSentAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await saveCampaignsList([migratedCampaign, ...existingList], options?.actorUid);
    await saveAutoPromoConfig(
      {
        legacyMigration: {
          migratedHash: legacy.hash,
          migratedCampaignId: migratedCampaign.id,
          migratedAt: nowIso,
          legacyUpdatedAt: legacy.updatedAt,
        },
      },
      { uid: options?.actorUid, label: options?.actorLabel || 'system:legacy_migration' }
    );

    await writeAuditLog({
      actorUid: options?.actorUid ?? null,
      actorEmail: options?.actorLabel || legacy.updatedBy || 'system:legacy_migration',
      action: 'auto_promo_legacy_migrated',
      targetType: 'auto_promo_campaign',
      targetId: migratedCampaign.id,
      status: 'success',
      details: {
        title: migratedCampaign.title,
        trigger: options?.trigger || 'auto',
        valid: validation.valid,
        warnings: validation.warnings,
      },
    }).catch(() => {});

    return { migrated: true, campaign: migratedCampaign };
  })();

  try {
    return await legacyMigrationPromise;
  } finally {
    legacyMigrationPromise = null;
  }
}

/**
 * Called by /setpromo in promo-start-manager.ts after saving custom_promo_message.
 * Preserves the legacy template AND creates/updates a validated pending_approval Auto Promotion Pro campaign.
 */
export async function syncLegacySetPromoToAutoPromoCampaign(params: {
  text: string;
  actorLabel: string;
  actorUid?: string | null;
}): Promise<{
  ok: true;
  campaign: AutoPromoCampaign;
  action: 'created' | 'updated' | 'existing';
  validation: AutoPromoValidationResult;
} | { ok: false; error: string }> {
  const rawText = params.text.trim();
  if (rawText.length < 4) {
    return { ok: false, error: 'Promotion text must be at least 4 characters.' };
  }
  const hash = computeLegacyTemplateHash(rawText);
  const sanitizedText = sanitizeLegacyTemplateForTelegramHtml(rawText).slice(0, 3800);
  const title = deriveLegacyCampaignTitle(rawText);
  const [config, list] = await Promise.all([
    getAutoPromoConfig(),
    readRawAutoPromoCampaigns(),
  ]);
  const validation = validateAutoPromoCampaignInput({ title, text: sanitizedText }, config.timezone);

  const exactMatch = list.find((c) => c.legacySourceHash === hash);
  if (exactMatch) {
    return { ok: true, campaign: exactMatch, action: 'existing', validation: exactMatch.validation || validation };
  }

  const nowIso = new Date().toISOString();
  // If an unapproved legacy draft exists, update it in place; if previous legacy campaign was already approved/used, preserve it and create a fresh pending draft!
  const pendingLegacyIdx = list.findIndex(
    (c) => c.source === 'legacy_setpromo' && !c.approvedByOwner && (c.status === 'pending_approval' || c.status === 'draft' || c.status === 'rejected')
  );

  if (pendingLegacyIdx !== -1) {
    const existing = list[pendingLegacyIdx];
    const updated: AutoPromoCampaign = {
      ...existing,
      title,
      text: sanitizedText,
      status: 'pending_approval',
      approvedByOwner: false,
      approvedAt: null,
      approvedBy: null,
      rejectedAt: null,
      rejectedBy: null,
      rejectionReason: null,
      legacySourceHash: hash,
      validation,
      updatedAt: nowIso,
    };
    list[pendingLegacyIdx] = updated;
    await saveCampaignsList(list, params.actorUid);
    await saveAutoPromoConfig(
      {
        legacyMigration: {
          migratedHash: hash,
          migratedCampaignId: updated.id,
          migratedAt: nowIso,
          legacyUpdatedAt: nowIso,
        },
      },
      { uid: params.actorUid, label: params.actorLabel }
    );
    await writeAuditLog({
      actorUid: params.actorUid ?? null,
      actorEmail: params.actorLabel,
      action: 'auto_promo_legacy_synced',
      targetType: 'auto_promo_campaign',
      targetId: updated.id,
      status: 'success',
      details: { mode: 'updated', title: updated.title, valid: validation.valid },
    }).catch(() => {});
    return { ok: true, campaign: updated, action: 'updated', validation };
  }

  const created: AutoPromoCampaign = {
    id: `ap_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
    title,
    text: sanitizedText,
    imageUrl: null,
    buttons: [],
    categoryFilter: 'all',
    targetGroupIds: [],
    status: 'pending_approval',
    approvedByOwner: false,
    approvedAt: null,
    approvedBy: null,
    rejectedAt: null,
    rejectedBy: null,
    rejectionReason: null,
    startAt: null,
    expiresAt: null,
    source: 'legacy_setpromo',
    legacySourceHash: hash,
    validation,
    createdBy: params.actorLabel,
    sentCount: 0,
    failedCount: 0,
    skippedCount: 0,
    pendingCount: 0,
    lastSentAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await saveCampaignsList([created, ...list], params.actorUid);
  await saveAutoPromoConfig(
    {
      legacyMigration: {
        migratedHash: hash,
        migratedCampaignId: created.id,
        migratedAt: nowIso,
        legacyUpdatedAt: nowIso,
      },
    },
    { uid: params.actorUid, label: params.actorLabel }
  );
  await writeAuditLog({
    actorUid: params.actorUid ?? null,
    actorEmail: params.actorLabel,
    action: 'auto_promo_legacy_synced',
    targetType: 'auto_promo_campaign',
    targetId: created.id,
    status: 'success',
    details: { mode: 'created', title: created.title, valid: validation.valid },
  }).catch(() => {});

  return { ok: true, campaign: created, action: 'created', validation };
}

export async function diagnoseAutoPromoEligibility(params: {
  campaigns: AutoPromoCampaign[];
  config: AutoPromoConfig;
  now?: Date;
  campaignId?: string;
}): Promise<{
  eligibleCampaigns: AutoPromoCampaign[];
  diagnostics: AutoPromoDiagnostics;
}> {
  const now = params.now || new Date();
  const nowMs = now.getTime();
  const scoped = params.campaignId
    ? params.campaigns.filter((c) => c.id === params.campaignId)
    : params.campaigns;

  const eligibleCampaigns: AutoPromoCampaign[] = [];
  const pendingApprovalIds: string[] = [];
  const pausedIds: string[] = [];
  let futureScheduledCount = 0;
  let rejectedCount = 0;
  let expiredCount = 0;
  let earliestFutureMs: number | null = null;

  for (const c of scoped) {
    const startMs = c.startAt ? Date.parse(c.startAt) : NaN;
    const expiresMs = c.expiresAt ? Date.parse(c.expiresAt) : NaN;
    const isExpired = c.status === 'expired' || (Number.isFinite(expiresMs) && expiresMs <= nowMs);

    if (isExpired) {
      expiredCount += 1;
      continue;
    }
    if (c.status === 'rejected') {
      rejectedCount += 1;
      continue;
    }
    if (!c.approvedByOwner || c.status === 'pending_approval' || c.status === 'draft') {
      pendingApprovalIds.push(c.id);
      continue;
    }
    if (c.status === 'paused') {
      pausedIds.push(c.id);
      continue;
    }
    if (c.status === 'active' && Number.isFinite(startMs) && startMs > nowMs) {
      futureScheduledCount += 1;
      if (earliestFutureMs === null || startMs < earliestFutureMs) {
        earliestFutureMs = startMs;
      }
      continue;
    }
    if (c.status === 'active' && c.approvedByOwner) {
      eligibleCampaigns.push(c);
    }
  }

  const legacy = await getLegacyPromoTemplateSummary();
  const earliestFutureStartAt =
    earliestFutureMs !== null ? new Date(earliestFutureMs).toISOString() : null;
  const pendingApprovalCount = pendingApprovalIds.length;
  const pausedCount = pausedIds.length;

  let haltCode: AutoPromoHaltCode = 'none';
  let haltReason: string | null = null;
  let actionableHint: string | null = null;

  if (eligibleCampaigns.length === 0) {
    if (params.campaignId && scoped.length === 0) {
      haltCode = 'campaign_not_found';
      haltReason = `Campaign ID "${params.campaignId}" does not exist.`;
      actionableHint = 'Run /promocampaigns to view valid Campaign IDs.';
    } else if (scoped.length === 0) {
      haltCode = 'no_campaigns';
      haltReason = legacy.hasTemplate
        ? 'No Auto Promotion Pro campaigns exist yet, but a saved /setpromo template is available.'
        : 'No promotion campaigns exist yet.';
      actionableHint = legacy.hasTemplate
        ? 'Run /promoimport (or click "Import /setpromo Template" in Promotion Center), then approve it to start deliveries.'
        : 'Create a campaign with /setpromo <message> or in Promotion Center, then approve it before running /promonow.';
    } else if (pendingApprovalCount > 0) {
      haltCode = 'pending_approval';
      const firstId = pendingApprovalIds[0];
      haltReason = `${pendingApprovalCount} campaign(s) awaiting Admin/Owner approval (${pendingApprovalIds.slice(0, 3).join(', ')}).`;
      actionableHint = `Approve in Promotion Center or run /promoapprove ${firstId}, then execute /promonow ${firstId}.`;
    } else if (pausedCount > 0) {
      haltCode = 'all_paused';
      const firstId = pausedIds[0];
      haltReason = `${pausedCount} approved campaign(s) are currently paused (${pausedIds.slice(0, 3).join(', ')}).`;
      actionableHint = `Resume with /promoresume ${firstId} or in Promotion Center before running /promonow.`;
    } else if (futureScheduledCount > 0) {
      haltCode = 'future_scheduled';
      haltReason = `${futureScheduledCount} campaign(s) scheduled for future start${
        earliestFutureStartAt
          ? ` (next: ${formatTimestampInTimezone(earliestFutureStartAt, params.config.timezone)})`
          : ''
      }.`;
      actionableHint = 'Wait until the scheduled start time or edit the campaign start time in Promotion Center.';
    } else if (rejectedCount > 0) {
      haltCode = 'all_rejected';
      haltReason = `${rejectedCount} campaign(s) were rejected during review.`;
      actionableHint = 'Edit a rejected campaign in Promotion Center or save a new template with /setpromo <text>.';
    } else if (expiredCount > 0) {
      haltCode = 'all_expired';
      haltReason = `${expiredCount} campaign(s) have expired.`;
      actionableHint = 'Extend the expiry time in Promotion Center or create a new campaign.';
    } else {
      haltCode = 'no_campaigns';
      haltReason = 'No approved active campaigns matched start/expiry schedule.';
      actionableHint = 'Run /promocampaigns to inspect campaign statuses.';
    }
  }

  return {
    eligibleCampaigns,
    diagnostics: {
      eligibleCount: eligibleCampaigns.length,
      totalCampaigns: scoped.length,
      pendingApprovalCount,
      pendingApprovalIds,
      futureScheduledCount,
      pausedCount,
      pausedIds,
      rejectedCount,
      expiredCount,
      earliestFutureStartAt,
      hasLegacyPromoTemplate: legacy.hasTemplate,
      legacyPromoPreview: legacy.text ? legacy.text.slice(0, 180) : null,
      legacyMigratedCampaignId: params.config.legacyMigration?.migratedCampaignId || null,
      haltCode,
      haltReason,
      actionableHint,
    },
  };
}

async function syncNextRunAtForCampaignSchedule(
  campaign: AutoPromoCampaign,
  actor?: { uid?: string | null; label: string }
): Promise<void> {
  if (campaign.status !== 'active' || !campaign.approvedByOwner) return;
  const config = await getAutoPromoConfig();
  if (!config.enabled || config.emergencyStop) return;

  const nowMs = Date.now();
  const expiresMs = campaign.expiresAt ? Date.parse(campaign.expiresAt) : NaN;
  if (Number.isFinite(expiresMs) && expiresMs <= nowMs) return;

  const startMs = campaign.startAt ? Date.parse(campaign.startAt) : NaN;
  const currentNextMs = config.nextRunAt ? Date.parse(config.nextRunAt) : NaN;

  let desiredNextAt: string | null = null;
  if (Number.isFinite(startMs) && startMs > nowMs) {
    if (!Number.isFinite(currentNextMs) || startMs < currentNextMs) {
      desiredNextAt = new Date(startMs).toISOString();
    }
  } else if (
    !Number.isFinite(currentNextMs) ||
    (config.lastRunSummary?.sent === 0 &&
      typeof config.lastRunSummary?.note === 'string' &&
      /no .*campaign|awaiting|created yet/i.test(config.lastRunSummary.note))
  ) {
    // Previous cycle halted due to zero eligible campaigns; make next tick run promptly
    desiredNextAt = new Date(nowMs + 5_000).toISOString();
  }

  if (desiredNextAt) {
    await saveAutoPromoConfig(
      { nextRunAt: desiredNextAt },
      { uid: actor?.uid, label: actor?.label || 'scheduler:sync' }
    );
  }
}

export async function createAutoPromoCampaign(
  payload: CampaignInputPayload,
  actor: { uid?: string | null; label: string; isOwner: boolean; autoApproveIfOwner?: boolean }
): Promise<{ ok: true; campaign: AutoPromoCampaign } | { ok: false; error: string; validation?: AutoPromoValidationResult }> {
  const config = await getAutoPromoConfig();
  const title = payload.title.trim();
  const text = payload.text.trim();
  const cleanImageUrl = payload.imageUrl?.trim() ? payload.imageUrl.trim() : null;

  const validation = validateAutoPromoCampaignInput(
    {
      title,
      text,
      imageUrl: cleanImageUrl,
      buttons: payload.buttons,
      startAt: payload.startAt,
      expiresAt: payload.expiresAt,
      targetGroupIds: payload.targetGroupIds,
    },
    config.timezone
  );

  if (!validation.valid) {
    return { ok: false, error: validation.errors[0] || 'Campaign validation failed.', validation };
  }

  const cleanButtons: AutoPromoButton[] = [];
  for (const btn of payload.buttons || []) {
    const bText = (btn.text || '').trim();
    const bUrl = (btn.url || '').trim();
    if (!bText && !bUrl) continue;
    cleanButtons.push({ text: bText, url: bUrl });
    if (cleanButtons.length >= 6) break;
  }

  const parsedStart = parseCampaignDateInput(payload.startAt, config.timezone);
  if (!parsedStart.ok) return { ok: false, error: `Start time error: ${parsedStart.error}`, validation };
  const parsedExpires = parseCampaignDateInput(payload.expiresAt, config.timezone);
  if (!parsedExpires.ok) return { ok: false, error: `Expiry time error: ${parsedExpires.error}`, validation };

  const startAt = parsedStart.iso;
  const expiresAt = parsedExpires.iso;

  const nowMs = Date.now();
  const isAlreadyExpired = Boolean(expiresAt && Date.parse(expiresAt) <= nowMs);
  if (isAlreadyExpired && actor.isOwner && actor.autoApproveIfOwner) {
    return { ok: false, error: 'Cannot activate a campaign whose expiry time is already in the past.', validation };
  }

  const nowIso = new Date().toISOString();
  const approved = Boolean(actor.isOwner && actor.autoApproveIfOwner);
  const campaign: AutoPromoCampaign = {
    id: `ap_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
    title,
    text,
    imageUrl: cleanImageUrl,
    buttons: cleanButtons,
    categoryFilter: (payload.categoryFilter || 'all').trim() || 'all',
    targetGroupIds: Array.from(new Set((payload.targetGroupIds || []).filter((n) => Number.isInteger(n) && n > 0))),
    status: isAlreadyExpired ? 'expired' : approved ? 'active' : 'pending_approval',
    approvedByOwner: approved,
    approvedAt: approved ? nowIso : null,
    approvedBy: approved ? actor.label : null,
    rejectedAt: null,
    rejectedBy: null,
    rejectionReason: null,
    startAt,
    expiresAt,
    source: payload.source || 'manual',
    legacySourceHash: payload.legacySourceHash || null,
    validation,
    createdBy: actor.label,
    sentCount: 0,
    failedCount: 0,
    skippedCount: 0,
    pendingCount: 0,
    lastSentAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const list = await readRawAutoPromoCampaigns();
  await saveCampaignsList([campaign, ...list], actor.uid);

  if (campaign.status === 'active' && campaign.approvedByOwner) {
    await syncNextRunAtForCampaignSchedule(campaign, actor);
  }

  await writeAuditLog({
    actorUid: actor.uid ?? null,
    actorEmail: actor.label,
    action: 'auto_promo_campaign_created',
    targetType: 'auto_promo_campaign',
    targetId: campaign.id,
    status: 'success',
    details: { title: campaign.title, status: campaign.status, approvedByOwner: approved, source: campaign.source },
  }).catch(() => {});

  return { ok: true, campaign };
}

export async function updateAutoPromoCampaign(
  id: string,
  payload: Partial<CampaignInputPayload>,
  actor: { uid?: string | null; label: string; isOwner: boolean }
): Promise<{ ok: true; campaign: AutoPromoCampaign } | { ok: false; error: string; validation?: AutoPromoValidationResult }> {
  const list = await readRawAutoPromoCampaigns();
  const idx = list.findIndex((c) => c.id === id);
  if (idx === -1) return { ok: false, error: 'Campaign not found.' };
  const current = list[idx];

  const nextTitle = payload.title !== undefined ? payload.title.trim() : current.title;
  const nextImageUrl =
    payload.imageUrl !== undefined
      ? payload.imageUrl?.trim()
        ? payload.imageUrl.trim()
        : null
      : current.imageUrl;
  const nextText = payload.text !== undefined ? payload.text.trim() : current.text;
  const rawButtons = payload.buttons !== undefined ? payload.buttons : current.buttons;

  const config = await getAutoPromoConfig();
  const validation = validateAutoPromoCampaignInput(
    {
      title: nextTitle,
      text: nextText,
      imageUrl: nextImageUrl,
      buttons: rawButtons,
      startAt: payload.startAt !== undefined ? payload.startAt : current.startAt,
      expiresAt: payload.expiresAt !== undefined ? payload.expiresAt : current.expiresAt,
      targetGroupIds: payload.targetGroupIds !== undefined ? payload.targetGroupIds : current.targetGroupIds,
    },
    config.timezone
  );
  if (!validation.valid) {
    return { ok: false, error: validation.errors[0] || 'Campaign validation failed.', validation };
  }

  const cleanButtons: AutoPromoButton[] = [];
  for (const btn of rawButtons) {
    const bText = (btn.text || '').trim();
    const bUrl = (btn.url || '').trim();
    if (!bText && !bUrl) continue;
    cleanButtons.push({ text: bText, url: bUrl });
    if (cleanButtons.length >= 6) break;
  }

  let nextStartAt = current.startAt;
  if (payload.startAt !== undefined) {
    const parsedStart = parseCampaignDateInput(payload.startAt, config.timezone);
    if (!parsedStart.ok) return { ok: false, error: `Start time error: ${parsedStart.error}`, validation };
    nextStartAt = parsedStart.iso;
  }

  let nextExpiresAt = current.expiresAt;
  if (payload.expiresAt !== undefined) {
    const parsedExpires = parseCampaignDateInput(payload.expiresAt, config.timezone);
    if (!parsedExpires.ok) return { ok: false, error: `Expiry time error: ${parsedExpires.error}`, validation };
    nextExpiresAt = parsedExpires.iso;
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const isNowExpired = Boolean(nextExpiresAt && Date.parse(nextExpiresAt) <= nowMs);

  const contentChanged =
    nextText !== current.text ||
    nextImageUrl !== current.imageUrl ||
    JSON.stringify(cleanButtons) !== JSON.stringify(current.buttons);

  // Content changes made by a non-owner admin strictly require fresh owner approval
  let nextApproved = contentChanged && !actor.isOwner ? false : current.approvedByOwner;
  let nextApprovedAt = nextApproved ? current.approvedAt : null;
  let nextApprovedBy = nextApproved ? current.approvedBy : null;

  if (actor.isOwner && payload.approveAndActivate) {
    if (isNowExpired) {
      return { ok: false, error: 'Cannot activate a campaign whose expiry time is already in the past.', validation };
    }
    nextApproved = true;
    nextApprovedAt = nextApprovedAt || nowIso;
    nextApprovedBy = nextApprovedBy || actor.label;
  }

  let nextStatus: AutoPromoCampaignStatus = current.status;
  if (isNowExpired) {
    nextStatus = 'expired';
  } else if (!nextApproved) {
    nextStatus = 'pending_approval';
  } else if (actor.isOwner && payload.approveAndActivate) {
    nextStatus = 'active';
  } else if (current.status === 'expired' || current.status === 'rejected') {
    nextStatus = nextApproved ? 'paused' : 'pending_approval';
  }

  const updated: AutoPromoCampaign = {
    ...current,
    title: nextTitle,
    text: nextText,
    imageUrl: nextImageUrl,
    buttons: cleanButtons,
    categoryFilter:
      payload.categoryFilter !== undefined ? payload.categoryFilter.trim() || 'all' : current.categoryFilter,
    targetGroupIds:
      payload.targetGroupIds !== undefined
        ? Array.from(new Set(payload.targetGroupIds.filter((n) => Number.isInteger(n) && n > 0)))
        : current.targetGroupIds,
    startAt: nextStartAt,
    expiresAt: nextExpiresAt,
    approvedByOwner: nextApproved,
    approvedAt: nextApprovedAt,
    approvedBy: nextApprovedBy,
    rejectedAt: nextStatus === 'rejected' ? current.rejectedAt ?? null : null,
    rejectedBy: nextStatus === 'rejected' ? current.rejectedBy ?? null : null,
    rejectionReason: nextStatus === 'rejected' ? current.rejectionReason ?? null : null,
    validation,
    status: nextStatus,
    updatedAt: nowIso,
  };

  list[idx] = updated;
  await saveCampaignsList(list, actor.uid);

  if (updated.status === 'active' && updated.approvedByOwner) {
    await syncNextRunAtForCampaignSchedule(updated, actor);
  }

  await writeAuditLog({
    actorUid: actor.uid ?? null,
    actorEmail: actor.label,
    action: 'auto_promo_campaign_updated',
    targetType: 'auto_promo_campaign',
    targetId: id,
    status: 'success',
    details: { title: updated.title, contentChanged, status: updated.status },
  }).catch(() => {});

  return { ok: true, campaign: updated };
}

export async function approveAutoPromoCampaign(
  id: string,
  activateNow: boolean,
  actor: { uid?: string | null; label: string }
): Promise<{ ok: true; campaign: AutoPromoCampaign } | { ok: false; error: string; validation?: AutoPromoValidationResult }> {
  const [config, list] = await Promise.all([
    getAutoPromoConfig(),
    readRawAutoPromoCampaigns(),
  ]);
  const idx = list.findIndex((c) => c.id === id);
  if (idx === -1) return { ok: false, error: `Campaign ID "${id}" not found.` };

  const current = list[idx];
  const validation = validateAutoPromoCampaignInput(
    {
      title: current.title,
      text: current.text,
      imageUrl: current.imageUrl,
      buttons: current.buttons,
      startAt: current.startAt,
      expiresAt: current.expiresAt,
      targetGroupIds: current.targetGroupIds,
    },
    config.timezone
  );
  if (!validation.valid) {
    return {
      ok: false,
      error: `Campaign validation failed before approval: ${validation.errors.join(' ')}`,
      validation,
    };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const isExpired = Boolean(
    current.status === 'expired' ||
      (current.expiresAt && Number.isFinite(Date.parse(current.expiresAt)) && Date.parse(current.expiresAt) <= nowMs)
  );
  if (isExpired && activateNow) {
    return {
      ok: false,
      error: 'Cannot activate an expired campaign. Edit and extend or clear its Expiry Time first.',
      validation,
    };
  }

  const nextStatus: AutoPromoCampaignStatus = isExpired
    ? 'expired'
    : activateNow
      ? 'active'
      : current.status === 'pending_approval' || current.status === 'draft' || current.status === 'rejected'
        ? 'paused'
        : current.status;

  const updated: AutoPromoCampaign = {
    ...current,
    approvedByOwner: true,
    approvedAt: nowIso,
    approvedBy: actor.label,
    rejectedAt: null,
    rejectedBy: null,
    rejectionReason: null,
    validation,
    status: nextStatus,
    updatedAt: nowIso,
  };
  list[idx] = updated;
  await saveCampaignsList(list, actor.uid);

  if (updated.status === 'active') {
    await syncNextRunAtForCampaignSchedule(updated, actor);
  }

  await writeAuditLog({
    actorUid: actor.uid ?? null,
    actorEmail: actor.label,
    action: 'auto_promo_campaign_approved',
    targetType: 'auto_promo_campaign',
    targetId: id,
    status: 'success',
    details: { title: updated.title, status: updated.status },
  }).catch(() => {});

  return { ok: true, campaign: updated };
}

export async function rejectAutoPromoCampaign(
  id: string,
  reason: string,
  actor: { uid?: string | null; label: string }
): Promise<{ ok: true; campaign: AutoPromoCampaign } | { ok: false; error: string }> {
  const list = await readRawAutoPromoCampaigns();
  const idx = list.findIndex((c) => c.id === id);
  if (idx === -1) return { ok: false, error: `Campaign ID "${id}" not found.` };

  const current = list[idx];
  const nowIso = new Date().toISOString();
  const cleanReason = (reason || 'Rejected during admin review.').trim().slice(0, 300);

  const updated: AutoPromoCampaign = {
    ...current,
    approvedByOwner: false,
    approvedAt: null,
    approvedBy: null,
    rejectedAt: nowIso,
    rejectedBy: actor.label,
    rejectionReason: cleanReason,
    status: 'rejected',
    updatedAt: nowIso,
  };
  list[idx] = updated;
  await saveCampaignsList(list, actor.uid);

  await writeAuditLog({
    actorUid: actor.uid ?? null,
    actorEmail: actor.label,
    action: 'auto_promo_campaign_rejected',
    targetType: 'auto_promo_campaign',
    targetId: id,
    status: 'success',
    details: { title: updated.title, reason: cleanReason },
  }).catch(() => {});

  return { ok: true, campaign: updated };
}

export async function importLegacyPromoAsPendingDraft(
  actor: {
    uid?: string | null;
    label: string;
  },
  options?: { forceNew?: boolean }
): Promise<
  | { ok: true; campaign: AutoPromoCampaign; alreadyImported: boolean; validation: AutoPromoValidationResult }
  | { ok: false; error: string }
> {
  const legacy = await getLegacyPromoTemplateSummary();
  if (!legacy.hasTemplate || !legacy.text || !legacy.hash) {
    return { ok: false, error: 'No saved legacy /setpromo message template found in database.' };
  }

  const [config, list] = await Promise.all([
    getAutoPromoConfig(),
    readRawAutoPromoCampaigns(),
  ]);

  if (!options?.forceNew) {
    const existing = list.find((c) => c.legacySourceHash === legacy.hash);
    if (existing) {
      const validation =
        existing.validation ||
        validateAutoPromoCampaignInput({ title: existing.title, text: existing.text }, config.timezone);
      return { ok: true, campaign: existing, alreadyImported: true, validation };
    }
  }

  const sanitizedText = sanitizeLegacyTemplateForTelegramHtml(legacy.text).slice(0, 3800);
  const title = deriveLegacyCampaignTitle(legacy.text);

  // Strictly create as pending_approval — NEVER bypass owner/admin approval!
  const created = await createAutoPromoCampaign(
    {
      title,
      text: sanitizedText,
      categoryFilter: 'all',
      targetGroupIds: [],
      source: 'legacy_setpromo',
      legacySourceHash: legacy.hash,
    },
    {
      uid: actor.uid,
      label: actor.label,
      isOwner: false,
      autoApproveIfOwner: false,
    }
  );
  if (!created.ok) return { ok: false, error: created.error };

  await saveAutoPromoConfig(
    {
      legacyMigration: {
        migratedHash: legacy.hash,
        migratedCampaignId: created.campaign.id,
        migratedAt: created.campaign.createdAt,
        legacyUpdatedAt: legacy.updatedAt,
      },
    },
    { uid: actor.uid, label: actor.label }
  ).catch(() => {});

  return {
    ok: true,
    campaign: created.campaign,
    alreadyImported: false,
    validation:
      created.campaign.validation ||
      validateAutoPromoCampaignInput({ title, text: sanitizedText }, config.timezone),
  };
}

export async function setAutoPromoCampaignAction(
  id: string,
  action: 'pause' | 'resume' | 'delete',
  actor: { uid?: string | null; label: string; isOwner: boolean }
): Promise<{ ok: true; deleted?: boolean; campaign?: AutoPromoCampaign } | { ok: false; error: string }> {
  const [config, list] = await Promise.all([
    getAutoPromoConfig(),
    readRawAutoPromoCampaigns(),
  ]);
  const idx = list.findIndex((c) => c.id === id);
  if (idx === -1) return { ok: false, error: `Campaign ID "${id}" not found.` };

  const target = list[idx];
  if (action === 'delete') {
    const nextList = list.filter((c) => c.id !== id);
    await saveCampaignsList(nextList, actor.uid);
    await writeAuditLog({
      actorUid: actor.uid ?? null,
      actorEmail: actor.label,
      action: 'auto_promo_campaign_deleted',
      targetType: 'auto_promo_campaign',
      targetId: id,
      status: 'success',
      details: { title: target.title },
    }).catch(() => {});
    return { ok: true, deleted: true };
  }

  if (action === 'resume') {
    if (
      target.status === 'expired' ||
      (target.expiresAt && Number.isFinite(Date.parse(target.expiresAt)) && Date.parse(target.expiresAt) <= Date.now())
    ) {
      return {
        ok: false,
        error: 'Cannot resume an expired campaign. Edit and extend or clear its Expiry Time first.',
      };
    }
    const validation = validateAutoPromoCampaignInput(
      {
        title: target.title,
        text: target.text,
        imageUrl: target.imageUrl,
        buttons: target.buttons,
        startAt: target.startAt,
        expiresAt: target.expiresAt,
        targetGroupIds: target.targetGroupIds,
      },
      config.timezone
    );
    if (!validation.valid) {
      return { ok: false, error: `Cannot activate invalid campaign: ${validation.errors[0]}` };
    }
    target.validation = validation;

    if (!target.approvedByOwner || target.status === 'rejected') {
      if (!actor.isOwner) {
        return {
          ok: false,
          error: 'Campaign must be previewed and approved by the Owner before activation.',
        };
      }
      target.approvedByOwner = true;
      target.approvedAt = new Date().toISOString();
      target.approvedBy = actor.label;
      target.rejectedAt = null;
      target.rejectedBy = null;
      target.rejectionReason = null;
    }
  }

  target.status = action === 'pause' ? 'paused' : 'active';
  target.updatedAt = new Date().toISOString();
  list[idx] = target;
  await saveCampaignsList(list, actor.uid);

  if (target.status === 'active' && target.approvedByOwner) {
    await syncNextRunAtForCampaignSchedule(target, actor);
  }

  await writeAuditLog({
    actorUid: actor.uid ?? null,
    actorEmail: actor.label,
    action: `auto_promo_campaign_${action}d`,
    targetType: 'auto_promo_campaign',
    targetId: id,
    status: 'success',
    details: { title: target.title, status: target.status },
  }).catch(() => {});

  return { ok: true, campaign: target };
}

// ============================================================
// Group Eligibility, Opt-Out & Live Permission Verification
// ============================================================

export async function setGroupPromoOptOut(
  groupIdOrChatId: number | string,
  optOut: boolean,
  actorLabel: string,
  uid?: string | null
): Promise<{ ok: true; groupTitle: string; promoOptOut: boolean } | { ok: false; error: string }> {
  const matches = await db
    .select()
    .from(groups)
    .where(
      typeof groupIdOrChatId === 'number'
        ? eq(groups.id, groupIdOrChatId)
        : eq(groups.telegramChatId, String(groupIdOrChatId))
    )
    .limit(1);

  if (matches.length === 0) {
    return { ok: false, error: 'Connected group not found.' };
  }
  const grp = matches[0];
  const prefs = await getGroupPrefsMap();
  const prev = prefs[grp.telegramChatId] || {
    promoOptOut: false,
    optedOutAt: null,
    optedOutBy: null,
    permissionOk: null,
    permissionNote: null,
    lastPermissionCheckedAt: null,
    lastDeliveredAt: null,
    lastMessageHash: null,
    dailyCounts: {},
  };

  prefs[grp.telegramChatId] = {
    ...prev,
    promoOptOut: optOut,
    optedOutAt: optOut ? new Date().toISOString() : null,
    optedOutBy: optOut ? actorLabel : null,
  };
  await saveGroupPrefsMap(prefs, uid);
  await writeAuditLog({
    actorUid: uid ?? null,
    actorEmail: actorLabel,
    action: optOut ? 'auto_promo_group_opted_out' : 'auto_promo_group_opted_in',
    targetType: 'group',
    targetId: String(grp.id),
    status: 'success',
    details: { telegramChatId: grp.telegramChatId, title: grp.title, optOut },
  }).catch(() => {});

  return { ok: true, groupTitle: grp.title, promoOptOut: optOut };
}

async function verifyGroupBotSendPermission(
  chatId: string,
  botId: number | null,
  prefs: Record<string, AutoPromoGroupPref>,
  forceRefresh = false
): Promise<{ ok: boolean; note: string; status?: string }> {
  const pref = prefs[chatId];
  const checkedAt = pref?.lastPermissionCheckedAt ? Date.parse(pref.lastPermissionCheckedAt) : 0;
  if (!forceRefresh && pref && pref.permissionOk !== null && Date.now() - checkedAt < 10 * 60_000) {
    return {
      ok: pref.permissionOk,
      note: pref.permissionNote || (pref.permissionOk ? 'Cached verified permission' : 'Permission blocked'),
    };
  }

  if (!botId) {
    return { ok: false, note: 'Telegram bot is offline / not verified.' };
  }

  const res = await getTelegramChatMember(chatId, botId);
  const nowIso = new Date().toISOString();
  const basePref: AutoPromoGroupPref = pref || {
    promoOptOut: false,
    optedOutAt: null,
    optedOutBy: null,
    permissionOk: null,
    permissionNote: null,
    lastPermissionCheckedAt: null,
    lastDeliveredAt: null,
    lastMessageHash: null,
    dailyCounts: {},
  };

  if (!res.ok) {
    const note = res.error || 'Bot not reachable in chat';
    prefs[chatId] = {
      ...basePref,
      permissionOk: false,
      permissionNote: note,
      lastPermissionCheckedAt: nowIso,
    };
    return { ok: false, note };
  }

  const st = res.member.status;
  const canSend =
    st === 'creator' ||
    st === 'administrator' ||
    (st === 'member' && res.member.can_send_messages !== false) ||
    (st === 'restricted' && res.member.can_send_messages === true);

  const note = canSend
    ? `Verified ${st}`
    : `Bot status "${st}" lacks send permission`;

  prefs[chatId] = {
    ...basePref,
    permissionOk: canSend,
    permissionNote: note,
    lastPermissionCheckedAt: nowIso,
  };
  return { ok: canSend, note, status: st };
}

export async function getAutoPromoGroupReports(verifyLive = false): Promise<EligibleGroupReport[]> {
  const [config, rawGroups, prefs] = await Promise.all([
    getAutoPromoConfig(),
    db.select().from(groups).where(eq(groups.isActive, true)).orderBy(desc(groups.memberCount)),
    getGroupPrefsMap(),
  ]);

  // Strictly include real Telegram groups/supergroups (negative chat IDs only; exclude private user IDs)
  const allGroups = rawGroups.filter((g) => isValidTelegramGroupChatId(g.telegramChatId));

  const now = new Date();
  const { dateKey } = getLocalHourAndDateKey(now, config.timezone);
  const botInfo = verifyLive ? await getVerifiedBotInfo().catch(() => null) : null;
  let prefsUpdated = false;

  const reports: EligibleGroupReport[] = [];
  for (const g of allGroups) {
    const p = prefs[g.telegramChatId];
    if (verifyLive && botInfo?.id && !p?.promoOptOut) {
      await verifyGroupBotSendPermission(g.telegramChatId, botInfo.id, prefs, true);
      prefsUpdated = true;
    }
    const updatedPref = prefs[g.telegramChatId];
    const promoOptOut = Boolean(updatedPref?.promoOptOut);
    const dailyCount = Number(updatedPref?.dailyCounts?.[dateKey] || 0);
    const botStatusOk =
      g.botStatus === 'administrator' || g.botStatus === 'creator' || g.botStatus === 'member';
    const permOk = updatedPref?.permissionOk ?? null;

    let eligibleNow = true;
    let eligibilityReason = 'Eligible';

    if (!g.isVerified) {
      eligibleNow = false;
      eligibilityReason = 'Group not verified';
    } else if (!botStatusOk) {
      eligibleNow = false;
      eligibilityReason = `Bot status is ${g.botStatus}`;
    } else if (promoOptOut) {
      eligibleNow = false;
      eligibilityReason = 'Opted out by group admin';
    } else if (permOk === false) {
      eligibleNow = false;
      eligibilityReason = updatedPref?.permissionNote || 'Bot lacks send permission';
    } else if (dailyCount >= config.maxPromosPerGroupPerDay) {
      eligibleNow = false;
      eligibilityReason = `Daily cap reached (${dailyCount}/${config.maxPromosPerGroupPerDay})`;
    } else if (updatedPref?.lastDeliveredAt) {
      const elapsedMin = (now.getTime() - Date.parse(updatedPref.lastDeliveredAt)) / 60_000;
      if (elapsedMin < config.minMinutesBetweenSameGroup) {
        eligibleNow = false;
        eligibilityReason = `Cooldown (${Math.ceil(config.minMinutesBetweenSameGroup - elapsedMin)}m left)`;
      }
    }

    reports.push({
      id: g.id,
      telegramChatId: g.telegramChatId,
      title: g.title,
      username: g.username,
      category: g.category,
      memberCount: g.memberCount,
      botStatus: g.botStatus,
      isActive: g.isActive,
      isVerified: g.isVerified,
      promoOptOut,
      optedOutAt: updatedPref?.optedOutAt ?? null,
      optedOutBy: updatedPref?.optedOutBy ?? null,
      permissionOk: permOk,
      permissionNote: updatedPref?.permissionNote ?? null,
      lastPermissionCheckedAt: updatedPref?.lastPermissionCheckedAt ?? null,
      lastDeliveredAt: updatedPref?.lastDeliveredAt ?? null,
      todayPromoCount: dailyCount,
      eligibleNow,
      eligibilityReason,
    });
  }

  if (prefsUpdated) {
    await saveGroupPrefsMap(prefs);
  }
  return reports;
}

// ============================================================
// Build Telegram Keyboard & Deliver Campaign Safely
// ============================================================

function buildCampaignReplyMarkup(
  campaign: AutoPromoCampaign,
  chatId: string,
  includeOptOutFooter = true
): Record<string, unknown> | undefined {
  const rows: Array<Array<Record<string, string>>> = [];
  for (let i = 0; i < campaign.buttons.length; i += 2) {
    const pair = campaign.buttons.slice(i, i + 2).map((b) => ({
      text: b.text,
      url: b.url,
    }));
    rows.push(pair);
  }
  if (includeOptOutFooter) {
    rows.push([{ text: '🔕 Group Opt-Out', callback_data: `ap:optout:${chatId}` }]);
  }
  return rows.length > 0 ? { inline_keyboard: rows } : undefined;
}

function extractRetryAfterSeconds(errorMsg: string, explicitRetryAfter?: number): number | undefined {
  if (typeof explicitRetryAfter === 'number' && Number.isFinite(explicitRetryAfter) && explicitRetryAfter > 0) {
    return Math.ceil(explicitRetryAfter);
  }
  const m = errorMsg.match(/retry\s+after\s+(\d+)/i);
  if (m) {
    const parsed = Number(m[1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

async function deliverCampaignToGroup(params: {
  campaign: AutoPromoCampaign;
  group: typeof groups.$inferSelect;
  triggerType: 'scheduled' | 'manual' | 'welcome' | 'retry';
  attempt: number;
  existingRecordId?: string;
}): Promise<{
  record: AutoPromoDeliveryRecord;
  sentDelta: number;
  failedDelta: number;
  skippedDelta: number;
  permissionFailed?: boolean;
  floodRetryAfterSec?: number;
}> {
  const nowIso = new Date().toISOString();
  const hash = computeContentHash(params.campaign);
  const replyMarkup = buildCampaignReplyMarkup(params.campaign, params.group.telegramChatId, true);

  let sendResult:
    | { ok: true; messageId: number }
    | { ok: false; error: string; errorCode?: number; retryAfter?: number };

  if (params.campaign.imageUrl) {
    const mediaRes = await sendTelegramMediaMessage({
      chatId: params.group.telegramChatId,
      mediaType: 'photo',
      mediaSource: 'url',
      mediaRef: params.campaign.imageUrl,
      caption: params.campaign.text.slice(0, 1024),
      parseMode: 'HTML',
      replyMarkup,
    });
    sendResult = mediaRes.ok
      ? { ok: true, messageId: mediaRes.messageId }
      : {
          ok: false,
          error: mediaRes.error,
          errorCode: mediaRes.errorCode,
          retryAfter: mediaRes.retryAfter,
        };
  } else {
    const msgRes = await sendTelegramMessage({
      chatId: params.group.telegramChatId,
      text: params.campaign.text,
      parseMode: 'HTML',
      disableWebPagePreview: false,
      replyMarkup,
    });
    sendResult = msgRes.ok
      ? { ok: true, messageId: msgRes.messageId }
      : {
          ok: false,
          error: msgRes.error,
          errorCode: msgRes.errorCode,
          retryAfter: msgRes.retryAfter,
        };
  }

  const baseId =
    params.existingRecordId || `dlv_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

  if (sendResult.ok) {
    return {
      record: {
        id: baseId,
        campaignId: params.campaign.id,
        campaignTitle: params.campaign.title,
        groupId: params.group.id,
        telegramChatId: params.group.telegramChatId,
        groupTitle: params.group.title,
        triggerType: params.triggerType,
        status: 'sent',
        telegramMessageId: sendResult.messageId,
        errorCode: null,
        errorMessage: null,
        retryAfterAt: null,
        attempt: params.attempt,
        messageHash: hash,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      sentDelta: 1,
      failedDelta: 0,
      skippedDelta: 0,
    };
  }

  const errCode = sendResult.errorCode ?? null;
  const retryAfterSec = extractRetryAfterSeconds(sendResult.error, sendResult.retryAfter);
  const isFloodWait = errCode === 429 || /too many requests|flood/i.test(sendResult.error);
  const isTransient =
    isFloodWait ||
    errCode === 500 ||
    errCode === 502 ||
    errCode === 503 ||
    errCode === 504 ||
    /timeout|network|etimedout|econnreset|abort/i.test(sendResult.error);

  const canRetry = isTransient && params.attempt < 3;
  if (canRetry) {
    const delaySec =
      typeof retryAfterSec === 'number' && retryAfterSec > 0
        ? Math.min(3600, retryAfterSec + 3)
        : 60 * params.attempt;
    return {
      record: {
        id: baseId,
        campaignId: params.campaign.id,
        campaignTitle: params.campaign.title,
        groupId: params.group.id,
        telegramChatId: params.group.telegramChatId,
        groupTitle: params.group.title,
        triggerType: params.triggerType,
        status: 'pending',
        telegramMessageId: null,
        errorCode: errCode || (isFloodWait ? 429 : null),
        errorMessage: `${sendResult.error} (retry scheduled in ${delaySec}s)`,
        retryAfterAt: new Date(Date.now() + delaySec * 1000).toISOString(),
        attempt: params.attempt,
        messageHash: hash,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      sentDelta: 0,
      failedDelta: 0,
      skippedDelta: 0,
      floodRetryAfterSec: isFloodWait ? delaySec : undefined,
    };
  }

  const permDenied =
    errCode === 403 ||
    /kicked|forbidden|not enough rights|have no rights to send|chat_write_forbidden|chat not found|deactivated/i.test(
      sendResult.error
    );

  return {
    record: {
      id: baseId,
      campaignId: params.campaign.id,
      campaignTitle: params.campaign.title,
      groupId: params.group.id,
      telegramChatId: params.group.telegramChatId,
      groupTitle: params.group.title,
      triggerType: params.triggerType,
      status: 'failed',
      telegramMessageId: null,
      errorCode: errCode,
      errorMessage: sendResult.error,
      retryAfterAt: null,
      attempt: params.attempt,
      messageHash: hash,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    sentDelta: 0,
    failedDelta: 1,
    skippedDelta: 0,
    permissionFailed: permDenied,
  };
}

// ============================================================
// Core Scheduled & Manual Promotion Cycle (Safe Lock + Rotation)
// ============================================================

export async function runAutoPromoCycle(options: {
  trigger: 'scheduled' | 'manual';
  actorLabel: string;
  actorUid?: string | null;
  campaignId?: string;
  ignoreQuietHours?: boolean;
}): Promise<{
  ok: boolean;
  sent: number;
  failed: number;
  skipped: number;
  pending: number;
  campaignIds: string[];
  executedCampaigns: ExecutedCampaignStat[];
  haltCode: AutoPromoHaltCode;
  actionableHint?: string | null;
  note: string;
  diagnostics?: AutoPromoDiagnostics;
}> {
  if (cycleInFlight) {
    return {
      ok: false,
      sent: 0,
      failed: 0,
      skipped: 0,
      pending: 0,
      campaignIds: [],
      executedCampaigns: [],
      haltCode: 'cycle_in_flight',
      actionableHint: 'Wait a few seconds for the active cycle to finish, then check /promostatus.',
      note: 'A promotion cycle is already running.',
    };
  }

  cycleInFlight = true;
  lastAbortSignal = false;

  try {
    const lockedRun = await withAutoPromoPgLock(async () => {
      const config = await getAutoPromoConfig();
      const now = new Date();

      if (config.emergencyStop) {
        return {
          ok: false,
          sent: 0,
          failed: 0,
          skipped: 0,
          pending: 0,
          campaignIds: [],
          executedCampaigns: [],
          haltCode: 'emergency_stop' as AutoPromoHaltCode,
          actionableHint: 'Clear Emergency Stop in /promosettings or Promotion Center before sending promotions.',
          note: 'Emergency Stop is active. Clear Emergency Stop before sending promotions.',
        };
      }

      if (options.trigger === 'scheduled' && !config.enabled) {
        return {
          ok: false,
          sent: 0,
          failed: 0,
          skipped: 0,
          pending: 0,
          campaignIds: [],
          executedCampaigns: [],
          haltCode: 'scheduler_disabled' as AutoPromoHaltCode,
          actionableHint: 'Run /promoon to enable automated scheduled runs, or run /promonow for a one-time delivery.',
          note: 'Auto Promotion scheduler is disabled.',
        };
      }

      if (options.trigger === 'scheduled' && !options.ignoreQuietHours && isWithinQuietHours(config, now)) {
        const nextScheduled = new Date(Date.now() + config.intervalMinutes * 60_000).toISOString();
        await saveAutoPromoConfig(
          {
            lastRunAt: now.toISOString(),
            nextRunAt: nextScheduled,
            lastRunSummary: {
              triggeredBy: options.actorLabel,
              sent: 0,
              failed: 0,
              skipped: 0,
              pending: 0,
              campaignIds: [],
              executedCampaigns: [],
              haltCode: 'none',
              finishedAt: now.toISOString(),
              note: `Skipped during Quiet Hours (${config.quietStartHour}:00-${config.quietEndHour}:00 ${config.timezone})`,
            },
          },
          { uid: options.actorUid, label: options.actorLabel }
        );
        return {
          ok: true,
          sent: 0,
          failed: 0,
          skipped: 0,
          pending: 0,
          campaignIds: [],
          executedCampaigns: [],
          haltCode: 'none' as AutoPromoHaltCode,
          note: `Skipped during Quiet Hours (${config.quietStartHour}:00-${config.quietEndHour}:00 ${config.timezone}).`,
        };
      }

      const botInfo = await getVerifiedBotInfo().catch(() => null);
      if (!botInfo?.id) {
        return {
          ok: false,
          sent: 0,
          failed: 0,
          skipped: 0,
          pending: 0,
          campaignIds: [],
          executedCampaigns: [],
          haltCode: 'bot_offline' as AutoPromoHaltCode,
          actionableHint: 'Verify TELEGRAM_BOT_TOKEN and restart the bot connection.',
          note: 'Telegram Bot is offline or not connected.',
        };
      }

      // listAutoPromoCampaigns automatically runs idempotent legacy /setpromo migration first
      const campaigns = await listAutoPromoCampaigns();
      const { eligibleCampaigns, diagnostics } = await diagnoseAutoPromoEligibility({
        campaigns,
        config,
        now,
        campaignId: options.campaignId,
      });

      if (eligibleCampaigns.length === 0) {
        const note = diagnostics.haltReason || 'No approved active campaigns matched start/expiry schedule.';
        const intervalNextMs = Date.now() + config.intervalMinutes * 60_000;
        const earliestFutureMs = diagnostics.earliestFutureStartAt
          ? Date.parse(diagnostics.earliestFutureStartAt)
          : NaN;
        const computedNextRunAt = !config.enabled
          ? null
          : Number.isFinite(earliestFutureMs) && earliestFutureMs > Date.now() && earliestFutureMs < intervalNextMs
            ? new Date(earliestFutureMs).toISOString()
            : new Date(intervalNextMs).toISOString();

        await saveAutoPromoConfig(
          {
            lastRunAt: now.toISOString(),
            nextRunAt: computedNextRunAt,
            lastRunSummary: {
              triggeredBy: options.actorLabel,
              sent: 0,
              failed: 0,
              skipped: 0,
              pending: 0,
              campaignIds: [],
              executedCampaigns: [],
              haltCode: diagnostics.haltCode,
              finishedAt: new Date().toISOString(),
              note,
            },
          },
          { uid: options.actorUid, label: options.actorLabel }
        );
        return {
          ok: false,
          sent: 0,
          failed: 0,
          skipped: 0,
          pending: 0,
          campaignIds: [],
          executedCampaigns: [],
          haltCode: diagnostics.haltCode,
          actionableHint: diagnostics.actionableHint,
          note,
          diagnostics,
        };
      }

      const rawGroups = await db
        .select()
        .from(groups)
        .where(and(eq(groups.isActive, true), eq(groups.isVerified, true)))
        .orderBy(desc(groups.memberCount));

      // Strictly filter to real negative-ID Telegram groups/supergroups
      const activeGroups = rawGroups.filter((g) => isValidTelegramGroupChatId(g.telegramChatId));

      if (activeGroups.length === 0) {
        const note = 'No verified active Telegram groups are connected yet.';
        await saveAutoPromoConfig(
          {
            lastRunAt: now.toISOString(),
            lastRunSummary: {
              triggeredBy: options.actorLabel,
              sent: 0,
              failed: 0,
              skipped: 0,
              pending: 0,
              campaignIds: eligibleCampaigns.map((c) => c.id),
              executedCampaigns: [],
              haltCode: 'no_eligible_groups',
              finishedAt: new Date().toISOString(),
              note,
            },
          },
          { uid: options.actorUid, label: options.actorLabel }
        );
        return {
          ok: false,
          sent: 0,
          failed: 0,
          skipped: 0,
          pending: 0,
          campaignIds: eligibleCampaigns.map((c) => c.id),
          executedCampaigns: [],
          haltCode: 'no_eligible_groups' as AutoPromoHaltCode,
          actionableHint: 'Add the bot to a verified Telegram group with send-message permission and check /promogroups verify.',
          note,
          diagnostics,
        };
      }

      const [prefs, existingHistory] = await Promise.all([
        getGroupPrefsMap(),
        getDeliveryHistory(),
      ]);
      const { dateKey } = getLocalHourAndDateKey(now, config.timezone);

      // Build duplicate-prevention lookup indexes from persistent delivery history
      const pendingRetryKeys = new Set<string>();
      const recentSentByPair = new Map<string, number>();
      const cooldownMs = config.minMinutesBetweenSameGroup * 60_000;
      const nowMs = Date.now();
      for (const h of existingHistory) {
        const pairKey = `${h.campaignId}:${h.groupId}`;
        if (h.status === 'pending' && h.attempt < 3) {
          pendingRetryKeys.add(pairKey);
        } else if (h.status === 'sent') {
          const ts = Date.parse(h.updatedAt || h.createdAt);
          if (Number.isFinite(ts)) {
            const prev = recentSentByPair.get(pairKey) || 0;
            if (ts > prev) recentSentByPair.set(pairKey, ts);
          }
        }
      }

      let sent = 0;
      let failed = 0;
      let skipped = 0;
      let pending = 0;
      let categoryOrTargetExcluded = 0;
      let consecutiveFloodWaits = 0;
      let floodDeferUntilMs = 0;
      let rotationCursor = config.rotationIndex % eligibleCampaigns.length;
      const newRecords: AutoPromoDeliveryRecord[] = [];
      const campaignStats = new Map<string, ExecutedCampaignStat>();

      const bumpStat = (campaign: AutoPromoCampaign, field: 'sent' | 'failed' | 'skipped' | 'pending') => {
        const cur = campaignStats.get(campaign.id) || {
          campaignId: campaign.id,
          title: campaign.title,
          sent: 0,
          failed: 0,
          skipped: 0,
          pending: 0,
        };
        cur[field] += 1;
        campaignStats.set(campaign.id, cur);
      };

      for (const grp of activeGroups) {
        // Stop immediately if emergency stop or disabled mid-loop
        if (lastAbortSignal) break;
        const freshCfg = await getAutoPromoConfig();
        if (freshCfg.emergencyStop || (options.trigger === 'scheduled' && !freshCfg.enabled)) {
          lastAbortSignal = true;
          break;
        }

        const pref: AutoPromoGroupPref = prefs[grp.telegramChatId] || {
          promoOptOut: false,
          optedOutAt: null,
          optedOutBy: null,
          permissionOk: null,
          permissionNote: null,
          lastPermissionCheckedAt: null,
          lastDeliveredAt: null,
          lastMessageHash: null,
          dailyCounts: {},
        };

        const recordSkip = (campaign: AutoPromoCampaign, reason: string) => {
          skipped += 1;
          bumpStat(campaign, 'skipped');
          newRecords.push({
            id: `skp_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
            campaignId: campaign.id,
            campaignTitle: campaign.title,
            groupId: grp.id,
            telegramChatId: grp.telegramChatId,
            groupTitle: grp.title,
            triggerType: options.trigger,
            status: 'skipped',
            telegramMessageId: null,
            errorCode: null,
            errorMessage: reason,
            retryAfterAt: null,
            attempt: 1,
            messageHash: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
        };

        // Pick a campaign targeting this group via rotation
        const groupMatchingCampaigns = eligibleCampaigns.filter((c) => {
          if (c.targetGroupIds.length > 0 && !c.targetGroupIds.includes(grp.id)) return false;
          if (c.categoryFilter && c.categoryFilter !== 'all') {
            return (grp.category || 'General').toLowerCase() === c.categoryFilter.toLowerCase();
          }
          return true;
        });

        if (groupMatchingCampaigns.length === 0) {
          categoryOrTargetExcluded += 1;
          continue;
        }

        // Prefer a different campaign hash than lastMessageHash when multiple campaigns exist;
        // when only 1 campaign matches, allow delivery once the cooldown window has elapsed!
        let chosen: AutoPromoCampaign | null = null;
        for (let offset = 0; offset < groupMatchingCampaigns.length; offset++) {
          const candidate = groupMatchingCampaigns[(rotationCursor + offset) % groupMatchingCampaigns.length];
          if (computeContentHash(candidate) !== pref.lastMessageHash) {
            chosen = candidate;
            rotationCursor = (rotationCursor + offset + 1) % eligibleCampaigns.length;
            break;
          }
        }
        if (!chosen) {
          const singleCandidate = groupMatchingCampaigns[rotationCursor % groupMatchingCampaigns.length];
          const lastDeliveredMs = pref.lastDeliveredAt ? Date.parse(pref.lastDeliveredAt) : 0;
          if (!lastDeliveredMs || Date.now() - lastDeliveredMs >= cooldownMs) {
            chosen = singleCandidate;
            rotationCursor = (rotationCursor + 1) % eligibleCampaigns.length;
          } else {
            const minsLeft = Math.ceil((cooldownMs - (Date.now() - lastDeliveredMs)) / 60_000);
            recordSkip(
              singleCandidate,
              `Duplicate prevention: exact campaign already delivered here (${minsLeft}m cooldown left).`
            );
            continue;
          }
        }

        const pairKey = `${chosen.id}:${grp.id}`;
        if (pendingRetryKeys.has(pairKey)) {
          recordSkip(chosen, 'Duplicate prevention: pending flood-limit retry is already queued for this group.');
          continue;
        }

        const lastPairSentMs = recentSentByPair.get(pairKey);
        if (lastPairSentMs && nowMs - lastPairSentMs < cooldownMs) {
          const minsLeft = Math.ceil((cooldownMs - (nowMs - lastPairSentMs)) / 60_000);
          recordSkip(
            chosen,
            `Duplicate prevention: campaign ${chosen.id} already delivered here (${minsLeft}m cooldown left).`
          );
          continue;
        }

        if (pref.promoOptOut) {
          recordSkip(chosen, 'Group admin opted out of Auto Promotion.');
          continue;
        }

        if (
          grp.botStatus !== 'administrator' &&
          grp.botStatus !== 'creator' &&
          grp.botStatus !== 'member'
        ) {
          recordSkip(chosen, `Bot status "${grp.botStatus}" is ineligible.`);
          continue;
        }

        const todayCount = Number(pref.dailyCounts?.[dateKey] || 0);
        if (todayCount >= config.maxPromosPerGroupPerDay) {
          recordSkip(
            chosen,
            `Daily group frequency limit reached (${todayCount}/${config.maxPromosPerGroupPerDay}).`
          );
          continue;
        }

        if (pref.lastDeliveredAt) {
          const minsSince = (Date.now() - Date.parse(pref.lastDeliveredAt)) / 60_000;
          if (minsSince < config.minMinutesBetweenSameGroup) {
            recordSkip(
              chosen,
              `Frequency cooldown active (${Math.ceil(config.minMinutesBetweenSameGroup - minsSince)}m remaining).`
            );
            continue;
          }
        }

        const permCheck = await verifyGroupBotSendPermission(grp.telegramChatId, botInfo.id, prefs, false);
        if (!permCheck.ok) {
          recordSkip(chosen, `Missing Telegram send permission (${permCheck.note}).`);
          continue;
        }

        // If Telegram already triggered repeated 429 flood-limits in this cycle, schedule cleanly for staggered retry
        if (consecutiveFloodWaits >= 3 && floodDeferUntilMs > Date.now()) {
          floodDeferUntilMs += 3_000;
          const retryIso = new Date(floodDeferUntilMs).toISOString();
          const deferredRecord: AutoPromoDeliveryRecord = {
            id: `dlv_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
            campaignId: chosen.id,
            campaignTitle: chosen.title,
            groupId: grp.id,
            telegramChatId: grp.telegramChatId,
            groupTitle: grp.title,
            triggerType: options.trigger,
            status: 'pending',
            telegramMessageId: null,
            errorCode: 429,
            errorMessage: `Deferred due to Telegram flood protection (scheduled retry at ${retryIso})`,
            retryAfterAt: retryIso,
            attempt: 1,
            messageHash: computeContentHash(chosen),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          newRecords.push(deferredRecord);
          pendingRetryKeys.add(pairKey);
          pending += 1;
          bumpStat(chosen, 'pending');
          continue;
        }

        // Real Telegram delivery
        const delivery = await deliverCampaignToGroup({
          campaign: chosen,
          group: grp,
          triggerType: options.trigger,
          attempt: 1,
        });
        newRecords.push(delivery.record);

        if (delivery.record.status === 'sent') {
          consecutiveFloodWaits = 0;
          sent += 1;
          bumpStat(chosen, 'sent');
          chosen.lastSentAt = delivery.record.updatedAt;
          recentSentByPair.set(pairKey, Date.now());
          const latestPref = prefs[grp.telegramChatId] || pref;
          prefs[grp.telegramChatId] = {
            ...latestPref,
            permissionOk: true,
            permissionNote: 'Verified send ok',
            lastPermissionCheckedAt: delivery.record.updatedAt,
            lastDeliveredAt: delivery.record.updatedAt,
            lastMessageHash: delivery.record.messageHash,
            dailyCounts: {
              [dateKey]: todayCount + 1,
            },
          };
        } else if (delivery.record.status === 'pending') {
          pending += 1;
          bumpStat(chosen, 'pending');
          pendingRetryKeys.add(pairKey);
          if (delivery.floodRetryAfterSec) {
            consecutiveFloodWaits += 1;
            floodDeferUntilMs = Math.max(floodDeferUntilMs, Date.now() + delivery.floodRetryAfterSec * 1000);
            const coolWaitMs = Math.min(delivery.floodRetryAfterSec * 1000, 8_000);
            await new Promise((r) => setTimeout(r, coolWaitMs));
            continue;
          }
        } else {
          failed += 1;
          bumpStat(chosen, 'failed');
          if (delivery.permissionFailed) {
            const latestPref = prefs[grp.telegramChatId] || pref;
            prefs[grp.telegramChatId] = {
              ...latestPref,
              permissionOk: false,
              permissionNote: delivery.record.errorMessage || 'Send permission denied',
              lastPermissionCheckedAt: delivery.record.updatedAt,
            };
          }
        }

        // Telegram anti-flood pacing delay between groups
        await new Promise((r) => setTimeout(r, 450));
      }

      // Persist updated campaign stats
      const updatedCampaigns = campaigns.map((c) => {
        const delta = campaignStats.get(c.id);
        if (!delta) return c;
        return {
          ...c,
          sentCount: c.sentCount + delta.sent,
          failedCount: c.failedCount + delta.failed,
          skippedCount: c.skippedCount + delta.skipped,
          pendingCount: c.pendingCount + delta.pending,
          lastSentAt: delta.sent > 0 ? new Date().toISOString() : c.lastSentAt,
          updatedAt: new Date().toISOString(),
        };
      });

      const executedCampaigns = Array.from(campaignStats.values());
      const campaignIds =
        executedCampaigns.length > 0
          ? executedCampaigns.map((e) => e.campaignId)
          : eligibleCampaigns.map((c) => c.id);

      await saveCampaignsList(updatedCampaigns, options.actorUid);
      await saveGroupPrefsMap(prefs, options.actorUid);
      await appendOrUpdateHistoryRecords(newRecords);

      const finishedIso = new Date().toISOString();
      let note = `Completed cycle across ${activeGroups.length} verified active group(s) (Campaign: ${campaignIds.join(', ')}).`;
      if (lastAbortSignal) {
        note = `Stopped immediately (${sent} sent before stop).`;
      } else if (sent === 0 && failed === 0 && pending === 0) {
        if (categoryOrTargetExcluded === activeGroups.length) {
          note = '0 deliveries: no active group matched the campaign category/target selection.';
        } else if (skipped > 0) {
          note = `0 deliveries: ${skipped} group(s) skipped (cooldown, daily cap, duplicate prevention, opt-out, or missing send permission).`;
        }
      }

      await saveAutoPromoConfig(
        {
          rotationIndex: rotationCursor,
          lastRunAt: finishedIso,
          nextRunAt:
            config.enabled && !config.emergencyStop && !lastAbortSignal
              ? new Date(Date.now() + config.intervalMinutes * 60_000).toISOString()
              : null,
          lastRunSummary: {
            triggeredBy: options.actorLabel,
            sent,
            failed,
            skipped,
            pending,
            campaignIds,
            executedCampaigns,
            haltCode: 'none',
            finishedAt: finishedIso,
            note,
          },
        },
        { uid: options.actorUid, label: options.actorLabel }
      );

      await writeAuditLog({
        actorUid: options.actorUid ?? null,
        actorEmail: options.actorLabel,
        action: options.trigger === 'manual' ? 'auto_promo_manual_run' : 'auto_promo_scheduled_run',
        targetType: 'auto_promo',
        targetId: options.campaignId || campaignIds[0] || 'rotation',
        status: failed > 0 && sent === 0 ? 'error' : 'success',
        details: { sent, failed, skipped, pending, campaignIds, totalGroupsChecked: activeGroups.length, note },
      }).catch(() => {});

      return {
        ok: true,
        sent,
        failed,
        skipped,
        pending,
        campaignIds,
        executedCampaigns,
        haltCode: 'none' as AutoPromoHaltCode,
        note,
        diagnostics,
      };
    });

    if (!lockedRun.acquired || !lockedRun.value) {
      return {
        ok: false,
        sent: 0,
        failed: 0,
        skipped: 0,
        pending: 0,
        campaignIds: [],
        executedCampaigns: [],
        haltCode: 'lock_busy',
        actionableHint: 'Wait a few seconds for the active execution lock to release.',
        note: 'Another promotion cycle holds the PostgreSQL execution lock.',
      };
    }

    return lockedRun.value;
  } finally {
    cycleInFlight = false;
  }
}

// ============================================================
// Safe Retry Queue Processor (handles 429 FloodWait / Transient Errors)
// ============================================================

export async function processPendingAutoPromoRetries(options?: {
  ignoreQuietHours?: boolean;
}): Promise<{ processed: number; sent: number; failed: number; skipped: number; rescheduled: number }> {
  const empty = { processed: 0, sent: 0, failed: 0, skipped: 0, rescheduled: 0 };
  if (cycleInFlight) return empty;
  try {
    const locked = await withAutoPromoPgLock(async () => {
      const config = await getAutoPromoConfig();
      if (config.emergencyStop) return empty;
      const inQuiet = !options?.ignoreQuietHours && isWithinQuietHours(config, new Date());

      const history = await getDeliveryHistory();
      const nowMs = Date.now();
      const dueRetries = history.filter(
        (h) =>
          h.status === 'pending' &&
          h.attempt < 3 &&
          (!h.retryAfterAt || Date.parse(h.retryAfterAt) <= nowMs) &&
          // Honor quiet hours for scheduled retries, but allow manual /promonow flood retries
          (!inQuiet || h.triggerType === 'manual')
      );
      if (dueRetries.length === 0) return empty;

      const campaigns = await readRawAutoPromoCampaigns();
      const prefs = await getGroupPrefsMap();
      const groupIds = Array.from(new Set(dueRetries.map((d) => d.groupId)));
      const groupRows = await db.select().from(groups).where(inArray(groups.id, groupIds));
      const groupById = new Map(groupRows.map((g) => [g.id, g]));
      const { dateKey } = getLocalHourAndDateKey(new Date(), config.timezone);

      const updatedRecords: AutoPromoDeliveryRecord[] = [];
      let processed = 0;
      let sent = 0;
      let failed = 0;
      let skipped = 0;
      let rescheduled = 0;

      for (const item of dueRetries.slice(0, 8)) {
        const freshCfg = await getAutoPromoConfig();
        if (freshCfg.emergencyStop) break;

        processed += 1;
        const anyCampaign = campaigns.find((c) => c.id === item.campaignId);
        const eligibleCampaign = campaigns.find(
          (c) =>
            c.id === item.campaignId &&
            c.status === 'active' &&
            c.approvedByOwner &&
            (!c.startAt || Date.parse(c.startAt) <= nowMs) &&
            (!c.expiresAt || Date.parse(c.expiresAt) > nowMs)
        );
        const grp = groupById.get(item.groupId);
        const pref = grp ? prefs[grp.telegramChatId] : undefined;
        const curCount = Number(pref?.dailyCounts?.[dateKey] || 0);

        const cancelPending = (reason: string) => {
          skipped += 1;
          if (anyCampaign) {
            anyCampaign.pendingCount = Math.max(0, anyCampaign.pendingCount - 1);
            anyCampaign.skippedCount += 1;
            anyCampaign.updatedAt = new Date().toISOString();
          }
          updatedRecords.push({
            ...item,
            status: 'skipped',
            errorMessage: reason,
            retryAfterAt: null,
            updatedAt: new Date().toISOString(),
          });
        };

        if (
          !eligibleCampaign ||
          !grp ||
          !grp.isActive ||
          !grp.isVerified ||
          !isValidTelegramGroupChatId(grp.telegramChatId) ||
          pref?.promoOptOut
        ) {
          cancelPending('Cancelled pending retry (campaign paused/expired or group ineligible/opted out).');
          continue;
        }

        if (curCount >= freshCfg.maxPromosPerGroupPerDay) {
          cancelPending(`Cancelled pending retry (daily limit ${curCount}/${freshCfg.maxPromosPerGroupPerDay} reached).`);
          continue;
        }

        if (
          item.messageHash &&
          pref?.lastMessageHash === item.messageHash &&
          pref?.lastDeliveredAt &&
          nowMs - Date.parse(pref.lastDeliveredAt) < freshCfg.minMinutesBetweenSameGroup * 60_000
        ) {
          cancelPending('Cancelled duplicate retry (identical promotion already delivered within cooldown).');
          continue;
        }

        const res = await deliverCampaignToGroup({
          campaign: eligibleCampaign,
          group: grp,
          triggerType: 'retry',
          attempt: item.attempt + 1,
          existingRecordId: item.id,
        });
        updatedRecords.push(res.record);

        if (res.record.status === 'sent') {
          sent += 1;
          eligibleCampaign.sentCount += 1;
          eligibleCampaign.lastSentAt = res.record.updatedAt;
          eligibleCampaign.pendingCount = Math.max(0, eligibleCampaign.pendingCount - 1);
          eligibleCampaign.updatedAt = res.record.updatedAt;
          prefs[grp.telegramChatId] = {
            ...(pref || {
              promoOptOut: false,
              optedOutAt: null,
              optedOutBy: null,
              permissionOk: true,
              permissionNote: 'Verified send ok',
              lastPermissionCheckedAt: res.record.updatedAt,
              lastDeliveredAt: null,
              lastMessageHash: null,
              dailyCounts: {},
            }),
            lastDeliveredAt: res.record.updatedAt,
            lastMessageHash: res.record.messageHash,
            dailyCounts: { [dateKey]: curCount + 1 },
          };
        } else if (res.record.status === 'failed') {
          failed += 1;
          eligibleCampaign.failedCount += 1;
          eligibleCampaign.pendingCount = Math.max(0, eligibleCampaign.pendingCount - 1);
          eligibleCampaign.updatedAt = res.record.updatedAt;
          if (res.permissionFailed) {
            prefs[grp.telegramChatId] = {
              ...(pref || {
                promoOptOut: false,
                optedOutAt: null,
                optedOutBy: null,
                permissionOk: false,
                permissionNote: null,
                lastPermissionCheckedAt: null,
                lastDeliveredAt: null,
                lastMessageHash: null,
                dailyCounts: {},
              }),
              permissionOk: false,
              permissionNote: res.record.errorMessage || 'Send permission denied',
              lastPermissionCheckedAt: res.record.updatedAt,
            };
          }
        } else if (res.record.status === 'pending') {
          rescheduled += 1;
        }

        await new Promise((r) => setTimeout(r, res.floodRetryAfterSec ? Math.min(res.floodRetryAfterSec * 1000, 5_000) : 500));
      }

      await appendOrUpdateHistoryRecords(updatedRecords);
      await saveCampaignsList(campaigns);
      await saveGroupPrefsMap(prefs);
      return { processed, sent, failed, skipped, rescheduled };
    });
    return locked.value || empty;
  } catch (err) {
    console.warn('[AutoPromoPro Retry] Processor error:', err);
    return empty;
  }
}

// ============================================================
// Welcome Promotion for Newly Connected Groups (Only Where Permitted)
// ============================================================

export async function maybeSendWelcomePromoForGroup(telegramChatId: string): Promise<void> {
  try {
    if (!isValidTelegramGroupChatId(telegramChatId)) return;
    const config = await getAutoPromoConfig();
    if (!config.enabled || config.emergencyStop || !config.welcomePromoEnabled) return;
    if (isWithinQuietHours(config, new Date())) return;

    const [grp] = await db
      .select()
      .from(groups)
      .where(and(eq(groups.telegramChatId, telegramChatId), eq(groups.isActive, true), eq(groups.isVerified, true)))
      .limit(1);
    if (!grp) return;

    const prefs = await getGroupPrefsMap();
    const pref = prefs[grp.telegramChatId];
    if (pref?.promoOptOut) return;

    const campaigns = await listAutoPromoCampaigns();
    const nowMs = Date.now();
    const targetCampaign =
      (config.welcomeCampaignId
        ? campaigns.find(
            (c) =>
              c.id === config.welcomeCampaignId &&
              c.approvedByOwner &&
              (c.status === 'active' || c.status === 'paused')
          )
        : undefined) ||
      campaigns.find(
        (c) =>
          c.approvedByOwner &&
          c.status === 'active' &&
          (!c.startAt || Date.parse(c.startAt) <= nowMs) &&
          (!c.expiresAt || Date.parse(c.expiresAt) > nowMs)
      );

    if (!targetCampaign) return;

    const botInfo = await getVerifiedBotInfo().catch(() => null);
    if (!botInfo?.id) return;

    const perm = await verifyGroupBotSendPermission(grp.telegramChatId, botInfo.id, prefs, true);
    if (!perm.ok) {
      await saveGroupPrefsMap(prefs);
      return;
    }

    // Prevent duplicate welcome promo within cooldown
    if (pref?.lastDeliveredAt) {
      const minsSince = (nowMs - Date.parse(pref.lastDeliveredAt)) / 60_000;
      if (minsSince < config.minMinutesBetweenSameGroup) return;
    }

    const delivery = await deliverCampaignToGroup({
      campaign: targetCampaign,
      group: grp,
      triggerType: 'welcome',
      attempt: 1,
    });

    await appendOrUpdateHistoryRecords([delivery.record]);
    const { dateKey } = getLocalHourAndDateKey(new Date(), config.timezone);
    if (delivery.record.status === 'sent') {
      targetCampaign.sentCount += 1;
      targetCampaign.lastSentAt = delivery.record.updatedAt;
      prefs[grp.telegramChatId] = {
        ...(prefs[grp.telegramChatId] || {
          promoOptOut: false,
          optedOutAt: null,
          optedOutBy: null,
          permissionOk: true,
          permissionNote: 'Verified send ok',
          lastPermissionCheckedAt: delivery.record.updatedAt,
          lastDeliveredAt: null,
          lastMessageHash: null,
          dailyCounts: {},
        }),
        lastDeliveredAt: delivery.record.updatedAt,
        lastMessageHash: delivery.record.messageHash,
        dailyCounts: {
          [dateKey]: Number(prefs[grp.telegramChatId]?.dailyCounts?.[dateKey] || 0) + 1,
        },
      };
    } else if (delivery.record.status === 'failed') {
      targetCampaign.failedCount += 1;
    } else if (delivery.record.status === 'pending') {
      targetCampaign.pendingCount += 1;
    }
    await saveCampaignsList(campaigns);
    await saveGroupPrefsMap(prefs);
  } catch (err) {
    console.warn('[AutoPromoPro] Welcome promo check error:', err);
  }
}

// ============================================================
// Scheduler Lifecycle (Duplicate-Free, Persists Across Restarts)
// ============================================================

export async function tickAutoPromoScheduler(): Promise<void> {
  if (cycleInFlight) return;
  try {
    const config = await getAutoPromoConfig();
    if (config.emergencyStop) return;

    // Always process due flood-limit retries (including from manual /promonow) unless Emergency Stop is active
    await processPendingAutoPromoRetries();

    if (!config.enabled) return;

    const nowMs = Date.now();
    const nextRunMs = config.nextRunAt ? Date.parse(config.nextRunAt) : 0;
    const lastRunMs = config.lastRunAt ? Date.parse(config.lastRunAt) : 0;
    const intervalMs = config.intervalMinutes * 60_000;

    const isDue =
      (nextRunMs > 0 && nowMs >= nextRunMs) ||
      (nextRunMs === 0 && (!lastRunMs || nowMs - lastRunMs >= intervalMs));

    if (isDue) {
      await runAutoPromoCycle({
        trigger: 'scheduled',
        actorLabel: 'scheduler:auto',
      });
    }
  } catch (err) {
    console.error('[AutoPromoPro Scheduler] Tick failed:', err);
  }
}

export function startAutoPromoScheduler(): void {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    void tickAutoPromoScheduler();
  }, 60_000);
  if (typeof schedulerTimer.unref === 'function') {
    schedulerTimer.unref();
  }
  // Auto-migrate any saved legacy /setpromo template & restore persisted schedule on boot
  setTimeout(() => {
    void ensureLegacyPromoMigrated({ trigger: 'startup' })
      .then((m) => {
        if (m.migrated && m.campaign) {
          console.log(`[AutoPromoPro] Auto-migrated legacy /setpromo template -> ${m.campaign.id} (pending_approval).`);
        }
      })
      .catch((err) => {
        console.warn('[AutoPromoPro] Startup legacy migration warning:', err);
      })
      .finally(() => {
        void getAutoPromoConfig().then((cfg) => {
          if (cfg.enabled && !cfg.emergencyStop && !cfg.nextRunAt) {
            void saveAutoPromoConfig(
              { nextRunAt: new Date(Date.now() + cfg.intervalMinutes * 60_000).toISOString() },
              { label: 'scheduler:restore' }
            );
          }
          void tickAutoPromoScheduler();
        });
      });
  }, 5_000);
  console.log('[AutoPromoPro] Persistent scheduler initialized (60s precision tick).');
}

export function stopAutoPromoScheduler(): void {
  lastAbortSignal = true;
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}

export function abortRunningAutoPromoImmediately(): void {
  lastAbortSignal = true;
}

// ============================================================
// AI Promotion Message Draft Generator (@google/genai)
// ============================================================

export async function generateAiPromoDraft(params: {
  topic: string;
  tone?: string;
  audience?: string;
  ctaLabel?: string;
}): Promise<{
  ok: true;
  draft: { title: string; text: string; buttonText: string };
} | { ok: false; error: string }> {
  const ai = getGeminiClient();
  if (!ai) {
    return { ok: false, error: 'GEMINI_API_KEY is not configured in server secrets.' };
  }

  try {
    const prompt = [
      'Generate a crisp, engaging Telegram promotional broadcast post in Telegram HTML format (only <b>, <i>, <code>, <a> tags supported — NO markdown ** or #).',
      `Topic / Offer: ${params.topic}`,
      `Tone: ${params.tone || 'Professional & High-Converting'}`,
      `Target Community: ${params.audience || 'Telegram Group Members & Creators'}`,
      `Call-to-Action Goal: ${params.ctaLabel || 'Join / Learn More'}`,
      'Keep message under 850 characters, clean typography, zero spammy clickbait, ready for Owner review.',
    ].join('\n');

    const { response } = await generateContentWithFallback({
      ai,
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            text: { type: Type.STRING },
            buttonText: { type: Type.STRING },
          },
          required: ['title', 'text', 'buttonText'],
        },
      },
      channel: 'auto_promo',
      feature: 'promo_ai_draft',
    });

    const parsed = JSON.parse(response.text || '{}') as {
      title?: string;
      text?: string;
      buttonText?: string;
    };
    if (!parsed.title || !parsed.text) {
      return { ok: false, error: 'Gemini returned an incomplete promotion draft.' };
    }
    return {
      ok: true,
      draft: {
        title: parsed.title.trim().slice(0, 120),
        text: parsed.text.trim().slice(0, 3500),
        buttonText: (parsed.buttonText || 'Open Now').trim().slice(0, 48),
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gemini AI draft generation failed.';
    return { ok: false, error: msg };
  }
}

// ============================================================
// Dashboard State Aggregator (Strictly Real Counts)
// ============================================================

export async function getAutoPromoDashboardState(verifyLivePermissions = false) {
  await ensureLegacyPromoMigrated({ trigger: 'dashboard' }).catch(() => {});

  const [config, campaigns, groupReports, history, audits] = await Promise.all([
    getAutoPromoConfig(),
    readRawAutoPromoCampaigns(),
    getAutoPromoGroupReports(verifyLivePermissions),
    getDeliveryHistory(),
    db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.targetType, 'auto_promo'))
      .orderBy(desc(auditLogs.createdAt))
      .limit(40)
      .catch(() => []),
  ]);

  const campaignAudits = await db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.targetType, 'auto_promo_campaign'))
    .orderBy(desc(auditLogs.createdAt))
    .limit(40)
    .catch(() => []);

  const combinedAudits = [...audits, ...campaignAudits]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 60);

  let sentTotal = 0;
  let failedTotal = 0;
  let skippedTotal = 0;
  let pendingTotal = 0;
  for (const h of history) {
    if (h.status === 'sent') sentTotal += 1;
    else if (h.status === 'failed') failedTotal += 1;
    else if (h.status === 'skipped') skippedTotal += 1;
    else if (h.status === 'pending') pendingTotal += 1;
  }

  const eligibleCount = groupReports.filter((g) => g.eligibleNow).length;
  const optedOutCount = groupReports.filter((g) => g.promoOptOut).length;
  const permissionBlockedCount = groupReports.filter((g) => !g.promoOptOut && g.permissionOk === false).length;

  const categories = Array.from(
    new Set(groupReports.map((g) => g.category || 'General').filter(Boolean))
  ).sort();

  const { diagnostics } = await diagnoseAutoPromoEligibility({
    campaigns,
    config,
    now: new Date(),
  });

  // Attach live validation snapshot to campaigns if not yet computed
  const enrichedCampaigns = campaigns.map((c) => ({
    ...c,
    validation:
      c.validation ||
      validateAutoPromoCampaignInput(
        {
          title: c.title,
          text: c.text,
          imageUrl: c.imageUrl,
          buttons: c.buttons,
          startAt: c.startAt,
          expiresAt: c.expiresAt,
          targetGroupIds: c.targetGroupIds,
        },
        config.timezone
      ),
  }));

  return {
    config,
    diagnostics,
    analytics: {
      totalCampaigns: enrichedCampaigns.length,
      activeCampaigns: enrichedCampaigns.filter((c) => c.status === 'active' && c.approvedByOwner).length,
      eligibleRightNowCampaigns: diagnostics.eligibleCount,
      futureScheduledCampaigns: diagnostics.futureScheduledCount,
      pendingApprovalCampaigns: enrichedCampaigns.filter(
        (c) => !c.approvedByOwner && c.status !== 'expired' && c.status !== 'rejected'
      ).length,
      rejectedCampaigns: enrichedCampaigns.filter((c) => c.status === 'rejected').length,
      totalConnectedGroups: groupReports.length,
      eligibleGroups: eligibleCount,
      optedOutGroups: optedOutCount,
      permissionBlockedGroups: permissionBlockedCount,
      sentDeliveries: sentTotal,
      failedDeliveries: failedTotal,
      skippedDeliveries: skippedTotal,
      pendingRetries: pendingTotal,
      cycleInFlight,
      inQuietHours: isWithinQuietHours(config, new Date()),
    },
    campaigns: enrichedCampaigns,
    groups: groupReports,
    categories,
    history: history.slice(0, 150),
    auditLogs: combinedAudits,
  };
}

// ============================================================
// Telegram Bot Commands (/promostatus, /promonow, /promotime,
// /promogroups, /promosettings, /promologs, /promocampaigns,
// /promoinfo, /promoapprove, /promoreject, /promopause,
// /promoresume, /promoimport, /promoretries + /promoon & /promooff)
// ============================================================

export const AUTO_PROMO_PRO_COMMANDS = new Set([
  'promoon',
  'promooff',
  'promostatus',
  'promonow',
  'promotime',
  'promogroups',
  'promosettings',
  'promologs',
  'promooptout',
  'promooptin',
  'promocampaigns',
  'promoinfo',
  'promoapprove',
  'promoreject',
  'promopause',
  'promoresume',
  'promoimport',
  'promoretries',
]);

function formatCycleResultForTelegram(res: Awaited<ReturnType<typeof runAutoPromoCycle>>): {
  text: string;
  replyMarkup?: Record<string, unknown>;
} {
  if (res.ok) {
    const campaignSummaryLines =
      res.executedCampaigns.length > 0
        ? [
            '',
            '<b>Campaign Execution Breakdown:</b>',
            ...res.executedCampaigns.map(
              (c) =>
                `• <code>${escapeHtml(c.campaignId)}</code> — <b>${escapeHtml(c.title.slice(0, 48))}</b>\n  Sent: <b>${c.sent}</b> · Failed: <b>${c.failed}</b> · Skipped: <b>${c.skipped}</b> · Pending: <b>${c.pending}</b>`
            ),
          ]
        : [];
    return {
      text: [
        '✅ <b>Manual Promotion Cycle Complete</b>',
        '',
        `• Campaign ID(s): ${res.campaignIds.length > 0 ? res.campaignIds.map((id) => `<code>${escapeHtml(id)}</code>`).join(', ') : '<i>None</i>'}`,
        `• Sent: <b>${res.sent}</b>`,
        `• Failed: <b>${res.failed}</b>`,
        `• Skipped: <b>${res.skipped}</b>`,
        `• Pending Flood Retry: <b>${res.pending}</b>`,
        ...campaignSummaryLines,
        '',
        `• Note: <i>${escapeHtml(res.note)}</i>`,
      ].join('\n'),
    };
  }

  // Clear, actionable contextual errors instead of misleading "Promotion Cycle Halted"
  let header = 'ℹ️ <b>Promotion Not Executed</b>';
  const buttons: Array<Array<{ text: string; callback_data: string }>> = [];
  const diag = res.diagnostics;

  switch (res.haltCode) {
    case 'no_campaigns':
      header = '📭 <b>No Promotion Campaign Configured</b>';
      if (diag?.hasLegacyPromoTemplate) {
        buttons.push([{ text: '📥 Import /setpromo Template', callback_data: 'ap:import' }]);
      }
      break;
    case 'pending_approval': {
      header = '⏳ <b>Campaign Awaiting Admin Approval</b>';
      const firstPendingId = diag?.pendingApprovalIds?.[0];
      if (firstPendingId) {
        buttons.push([
          { text: `✅ Approve & Activate (${firstPendingId})`, callback_data: `ap:approve:${firstPendingId}` },
          { text: '❌ Reject', callback_data: `ap:reject:${firstPendingId}` },
        ]);
      }
      break;
    }
    case 'all_paused': {
      header = '⏸️ <b>Approved Campaign Is Paused</b>';
      const firstPausedId = diag?.pausedIds?.[0];
      if (firstPausedId) {
        buttons.push([{ text: `▶️ Resume (${firstPausedId})`, callback_data: `ap:resume:${firstPausedId}` }]);
      }
      break;
    }
    case 'future_scheduled':
      header = '📅 <b>Campaign Scheduled for Later</b>';
      break;
    case 'all_rejected':
      header = '🚫 <b>No Approved Campaign (Previous Rejected)</b>';
      break;
    case 'all_expired':
      header = '⌛ <b>All Promotion Campaigns Expired</b>';
      break;
    case 'campaign_not_found':
      header = '🔎 <b>Campaign ID Not Found</b>';
      break;
    case 'emergency_stop':
      header = '🛑 <b>Emergency Stop Is Active</b>';
      buttons.push([{ text: '✅ Clear Emergency Stop', callback_data: 'ap:estop' }]);
      break;
    case 'no_eligible_groups':
      header = '👥 <b>No Eligible Verified Groups Found</b>';
      break;
    case 'bot_offline':
      header = '📡 <b>Telegram Bot Connection Unavailable</b>';
      break;
    default:
      header = '⚠️ <b>Promotion Could Not Run</b>';
      break;
  }

  const lines = [
    header,
    '',
    `• Reason: <b>${escapeHtml(res.note)}</b>`,
    ...(res.actionableHint ? [`• Next Step: <i>${escapeHtml(res.actionableHint)}</i>`] : []),
    '',
    `• Sent: <b>${res.sent}</b> · Failed: <b>${res.failed}</b> · Skipped: <b>${res.skipped}</b> · Pending: <b>${res.pending}</b>`,
    ...(diag
      ? [
          `• Campaigns: <b>${diag.totalCampaigns}</b> total (Ready: ${diag.eligibleCount} · Pending Approval: ${diag.pendingApprovalCount} · Paused: ${diag.pausedCount} · Rejected: ${diag.rejectedCount} · Expired: ${diag.expiredCount})`,
        ]
      : []),
  ];

  return {
    text: lines.join('\n'),
    replyMarkup: buttons.length > 0 ? { inline_keyboard: buttons } : undefined,
  };
}

export function buildCampaignControlKeyboard(campaign: AutoPromoCampaign) {
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  if (!campaign.approvedByOwner && campaign.status !== 'expired') {
    rows.push([
      { text: '✅ Approve & Activate', callback_data: `ap:approve:${campaign.id}` },
      { text: '❌ Reject', callback_data: `ap:reject:${campaign.id}` },
    ]);
  } else if (campaign.approvedByOwner && campaign.status === 'active') {
    rows.push([
      { text: '🚀 Run Now (/promonow)', callback_data: `ap:run:${campaign.id}` },
      { text: '⏸️ Pause', callback_data: `ap:pause:${campaign.id}` },
    ]);
  } else if (campaign.approvedByOwner && campaign.status === 'paused') {
    rows.push([
      { text: '▶️ Resume Campaign', callback_data: `ap:resume:${campaign.id}` },
    ]);
  }
  return rows.length > 0 ? { inline_keyboard: rows } : undefined;
}

export async function handleAutoPromoTelegramCommand(params: {
  command: string;
  rawArgsText: string;
  args: string[];
  chatId: string | number;
  chatType: string;
  messageId: number;
  from: { id: number; first_name?: string; username?: string };
}): Promise<{ handled: boolean; reason: string; command: string }> {
  const cmd = params.command.toLowerCase();
  const isGroup = params.chatType === 'group' || params.chatType === 'supergroup';
  const replyToMessageId = isGroup ? params.messageId : undefined;

  // Allow Group Admins inside their own group to run /promooptout & /promooptin
  if (cmd === 'promooptout' || cmd === 'promooptin') {
    if (!isGroup) {
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        text: `⚠️ Run <code>/${cmd}</code> inside the connected Telegram group where you want to toggle Auto Promotion.`,
      });
      return { handled: true, reason: `${cmd}_group_only`, command: cmd };
    }

    const [actor, chatMember] = await Promise.all([
      checkTelegramPromoActor(params.from.id, params.from.username),
      getTelegramChatMember(params.chatId, params.from.id),
    ]);
    const isGroupAdmin =
      chatMember.ok && (chatMember.member.status === 'creator' || chatMember.member.status === 'administrator');
    if (!actor.isOwner && !isGroupAdmin) {
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: '🚫 <b>Group Admin Only</b>\nOnly group administrators or the Bot Owner can change Auto Promotion opt-out for this chat.',
      });
      return { handled: true, reason: `${cmd}_denied`, command: cmd };
    }

    const res = await setGroupPromoOptOut(
      String(params.chatId),
      cmd === 'promooptout',
      actor.actorLabel
    );
    await sendTelegramMessage({
      chatId: params.chatId,
      parseMode: 'HTML',
      replyToMessageId,
      text: res.ok
        ? res.promoOptOut
          ? `🔕 <b>Auto Promotion Disabled for "${escapeHtml(res.groupTitle)}"</b>\nThis group has opted out and will receive zero automated promotions.`
          : `🔔 <b>Auto Promotion Re-Enabled for "${escapeHtml(res.groupTitle)}"</b>`
        : `⚠️ ${escapeHtml(res.error)}`,
    });
    return { handled: true, reason: `${cmd}_ok`, command: cmd };
  }

  const actor = await checkTelegramPromoActor(params.from.id, params.from.username);
  const config = await getAutoPromoConfig();

  const isGlobalOwnerCmd = [
    'promoon',
    'promooff',
    'promotime',
    'promonow',
    'promoapprove',
    'promoreject',
  ].includes(cmd);
  const hasPermission =
    actor.isOwner ||
    (!isGlobalOwnerCmd && actor.isAuthorizedAdmin && config.allowAdminsManageCampaigns) ||
    (['promostatus', 'promocampaigns', 'promoinfo', 'promogroups', 'promologs'].includes(cmd) &&
      actor.isAuthorizedAdmin);

  if (!hasPermission) {
    await sendTelegramMessage({
      chatId: params.chatId,
      parseMode: 'HTML',
      replyToMessageId,
      text: isGlobalOwnerCmd
        ? '🚫 <b>Owner Only</b>\nGlobal Auto Promotion ON/OFF, approvals, schedule, and manual execution are restricted strictly to the Bot Owner.'
        : '🚫 <b>Owner / Permitted Admin Required</b>\nAsk the Bot Owner to enable admin campaign management permission if needed.',
    });
    return { handled: true, reason: 'auto_promo_unauthorized', command: cmd };
  }

  switch (cmd) {
    case 'promoon': {
      await ensureLegacyPromoMigrated({ trigger: 'promoon', actorLabel: actor.actorLabel }).catch(() => {});
      const next = await saveAutoPromoConfig(
        {
          enabled: true,
          emergencyStop: false,
          nextRunAt: new Date(Date.now() + config.intervalMinutes * 60_000).toISOString(),
        },
        { label: actor.actorLabel }
      );
      await syncLegacyPromoEnabledFlag(true, actor.actorLabel);
      await writeAuditLog({
        actorEmail: actor.actorLabel,
        action: 'auto_promo_enabled',
        targetType: 'auto_promo',
        status: 'success',
        details: { intervalMinutes: next.intervalMinutes, via: 'telegram' },
      }).catch(() => {});

      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: [
          '🟢 <b>AUTO PROMOTION PRO — ENABLED</b>',
          '',
          `• Interval: <b>Every ${next.intervalMinutes} min</b> (${escapeHtml(next.timezone)})`,
          `• Next Scheduled Run: <code>${next.nextRunAt ? formatTimestampInTimezone(next.nextRunAt, next.timezone) : 'Soon'}</code>`,
          `• Quiet Hours: <b>${next.quietHoursEnabled ? `${next.quietStartHour}:00 - ${next.quietEndHour}:00` : 'OFF'}</b>`,
          '',
          '<i>Use <code>/promocampaigns</code> to inspect/approve campaigns or <code>/promonow</code> for an immediate cycle.</i>',
        ].join('\n'),
      });
      return { handled: true, reason: 'promoon_ok', command: cmd };
    }

    case 'promooff': {
      abortRunningAutoPromoImmediately();
      await saveAutoPromoConfig({ enabled: false, nextRunAt: null }, { label: actor.actorLabel });
      await syncLegacyPromoEnabledFlag(false, actor.actorLabel);
      await writeAuditLog({
        actorEmail: actor.actorLabel,
        action: 'auto_promo_disabled',
        targetType: 'auto_promo',
        status: 'success',
        details: { via: 'telegram' },
      }).catch(() => {});

      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: '🔴 <b>AUTO PROMOTION PRO — DISABLED</b>\nAll scheduled promotion jobs stopped immediately and state is persisted across restarts.',
      });
      return { handled: true, reason: 'promooff_ok', command: cmd };
    }

    case 'promostatus': {
      const state = await getAutoPromoDashboardState(false);
      const c = state.config;
      const a = state.analytics;
      const last = c.lastRunSummary;
      const lastCampIds = last?.campaignIds?.length ? last.campaignIds.map((id) => `<code>${escapeHtml(id)}</code>`).join(', ') : '—';
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: [
          '📊 <b>AUTO PROMOTION PRO — LIVE STATUS</b>',
          '',
          `• Scheduler: <b>${c.emergencyStop ? '🛑 EMERGENCY STOP' : c.enabled ? '🟢 ACTIVE' : '🔴 DISABLED'}</b>`,
          `• Interval: <b>${c.intervalMinutes} min</b> · Timezone: <code>${escapeHtml(c.timezone)}</code>`,
          `• Quiet Hours: <b>${c.quietHoursEnabled ? `${c.quietStartHour}:00–${c.quietEndHour}:00 (${a.inQuietHours ? 'IN QUIET HOURS' : 'CLEAR'})` : 'OFF'}</b>`,
          `• Welcome Promo: <b>${c.welcomePromoEnabled ? 'ON' : 'OFF'}</b>`,
          `• Next Run: <code>${c.nextRunAt ? formatTimestampInTimezone(c.nextRunAt, c.timezone) : '—'}</code>`,
          '',
          '<b>Campaigns &amp; Eligibility:</b>',
          `• Active Approved: <b>${a.activeCampaigns}</b> / ${a.totalCampaigns} (Ready Now: ${a.eligibleRightNowCampaigns} · Pending Approval: ${a.pendingApprovalCampaigns} · Scheduled: ${a.futureScheduledCampaigns} · Rejected: ${a.rejectedCampaigns})`,
          `• Eligible Verified Groups: <b>${a.eligibleGroups}</b> / ${a.totalConnectedGroups} (Opted-Out: ${a.optedOutGroups} · Blocked: ${a.permissionBlockedGroups})`,
          '',
          '<b>Verified Delivery Totals:</b>',
          `• Sent: <b>${a.sentDeliveries}</b> · Failed: <b>${a.failedDeliveries}</b> · Skipped: <b>${a.skippedDeliveries}</b> · Pending Retry: <b>${a.pendingRetries}</b>`,
          ...(last
            ? [
                '',
                '<b>Last Execution Summary:</b>',
                `• Campaign ID(s): ${lastCampIds}`,
                `• Sent: <b>${last.sent}</b> · Failed: <b>${last.failed}</b> · Skipped: <b>${last.skipped}</b> · Pending: <b>${last.pending}</b>`,
              ]
            : []),
          ...(state.diagnostics.haltReason
            ? [
                '',
                `ℹ️ <b>Status Notice:</b> ${escapeHtml(state.diagnostics.haltReason)}`,
                ...(state.diagnostics.actionableHint
                  ? [`• <i>${escapeHtml(state.diagnostics.actionableHint)}</i>`]
                  : []),
              ]
            : []),
        ].join('\n'),
        replyMarkup: buildPromoSettingsKeyboard(c, state.diagnostics.pendingApprovalIds[0]),
      });
      return { handled: true, reason: 'promostatus_ok', command: cmd };
    }

    case 'promonow': {
      const targetId = params.args[0]?.trim() || undefined;
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: targetId
          ? `🚀 <b>Executing approved campaign <code>${escapeHtml(targetId)}</code> on eligible verified groups...</b>`
          : '🚀 <b>Running Auto Promotion delivery cycle on eligible verified groups...</b>',
      });
      const res = await runAutoPromoCycle({
        trigger: 'manual',
        actorLabel: actor.actorLabel,
        campaignId: targetId,
        ignoreQuietHours: true,
      });
      const formatted = formatCycleResultForTelegram(res);
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: formatted.text,
        replyMarkup: formatted.replyMarkup,
      });
      return { handled: true, reason: res.ok ? 'promonow_ok' : `promonow_${res.haltCode}`, command: cmd };
    }

    case 'promocampaigns': {
      const campaigns = await listAutoPromoCampaigns();
      if (campaigns.length === 0) {
        const legacy = await getLegacyPromoTemplateSummary();
        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          replyToMessageId,
          text: legacy.hasTemplate
            ? '📭 <b>No Auto Promotion Pro campaigns yet.</b>\nA legacy <code>/setpromo</code> template is saved — run <code>/promoimport</code> to import it for review &amp; approval.'
            : '📭 <b>No Auto Promotion Pro campaigns yet.</b>\nRun <code>/setpromo &lt;message&gt;</code> or open Promotion Center to create your first campaign.',
          replyMarkup: legacy.hasTemplate
            ? { inline_keyboard: [[{ text: '📥 Import /setpromo Template', callback_data: 'ap:import' }]] }
            : undefined,
        });
        return { handled: true, reason: 'promocampaigns_empty', command: cmd };
      }

      const lines = [
        `📢 <b>AUTO PROMOTION PRO CAMPAIGNS (${campaigns.length})</b>`,
        '',
        ...campaigns.slice(0, 12).map((c) => {
          const icon =
            c.status === 'active' && c.approvedByOwner
              ? '🟢'
              : c.status === 'pending_approval' || !c.approvedByOwner
                ? '⏳'
                : c.status === 'paused'
                  ? '⏸️'
                  : c.status === 'rejected'
                    ? '❌'
                    : '⌛';
          return [
            `${icon} <b>${escapeHtml(c.title)}</b>`,
            `   ID: <code>${escapeHtml(c.id)}</code> · Status: <b>${c.status.toUpperCase()}</b> · ${c.approvedByOwner ? 'Approved' : 'Needs Approval'}`,
            `   Sent: <b>${c.sentCount}</b> · Failed: <b>${c.failedCount}</b> · Skipped: <b>${c.skippedCount}</b> · Pending: <b>${c.pendingCount}</b>`,
          ].join('\n');
        }),
        '',
        '<i>Commands: <code>/promoinfo &lt;id&gt;</code> · <code>/promoapprove &lt;id&gt;</code> · <code>/promoreject &lt;id&gt; [reason]</code> · <code>/promonow &lt;id&gt;</code></i>',
      ];

      const firstPending = campaigns.find((c) => !c.approvedByOwner && c.status !== 'rejected' && c.status !== 'expired');
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: lines.join('\n'),
        replyMarkup: firstPending ? buildCampaignControlKeyboard(firstPending) : undefined,
      });
      return { handled: true, reason: 'promocampaigns_ok', command: cmd };
    }

    case 'promoinfo': {
      const id = params.args[0]?.trim();
      const campaigns = await listAutoPromoCampaigns();
      const camp = id ? campaigns.find((c) => c.id === id) : campaigns[0];
      if (!camp) {
        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          replyToMessageId,
          text: id
            ? `🔎 Campaign ID <code>${escapeHtml(id)}</code> not found. Run <code>/promocampaigns</code> to view all IDs.`
            : '📭 No promotion campaigns exist yet. Create one with <code>/setpromo &lt;text&gt;</code>.',
        });
        return { handled: true, reason: 'promoinfo_not_found', command: cmd };
      }

      const val =
        camp.validation ||
        validateAutoPromoCampaignInput(
          {
            title: camp.title,
            text: camp.text,
            imageUrl: camp.imageUrl,
            buttons: camp.buttons,
            startAt: camp.startAt,
            expiresAt: camp.expiresAt,
          },
          config.timezone
        );

      const lines = [
        '📋 <b>CAMPAIGN DETAILS</b>',
        '',
        `• Campaign ID: <code>${escapeHtml(camp.id)}</code>`,
        `• Title: <b>${escapeHtml(camp.title)}</b>`,
        `• Status: <b>${camp.status.toUpperCase()}</b> · Approval: <b>${camp.approvedByOwner ? `Approved by ${escapeHtml(camp.approvedBy || 'Owner')}` : 'Pending Admin Approval'}</b>`,
        `• Source: <code>${escapeHtml(camp.source)}</code> · Category: <code>${escapeHtml(camp.categoryFilter)}</code>`,
        `• Validation: <b>${val.valid ? '✅ PASSED' : '❌ FAILED'}</b>${val.warnings.length ? ` (${val.warnings.length} warning)` : ''}`,
        ...(val.errors.length ? val.errors.map((e) => `  ⚠️ ${escapeHtml(e)}`) : []),
        ...(camp.rejectionReason ? [`• Rejection Reason: <i>${escapeHtml(camp.rejectionReason)}</i>`] : []),
        '',
        `• Sent: <b>${camp.sentCount}</b> · Failed: <b>${camp.failedCount}</b> · Skipped: <b>${camp.skippedCount}</b> · Pending: <b>${camp.pendingCount}</b>`,
        `• Last Sent: <code>${camp.lastSentAt ? formatTimestampInTimezone(camp.lastSentAt, config.timezone) : 'Never'}</code>`,
        '',
        '<b>Message Preview:</b>',
        escapeHtml(camp.text.slice(0, 700)),
      ];

      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: lines.join('\n'),
        replyMarkup: buildCampaignControlKeyboard(camp),
      });
      return { handled: true, reason: 'promoinfo_ok', command: cmd };
    }

    case 'promoapprove': {
      let id = params.args[0]?.trim();
      if (!id) {
        const list = await listAutoPromoCampaigns();
        const pendingList = list.filter((c) => !c.approvedByOwner && c.status !== 'rejected' && c.status !== 'expired');
        if (pendingList.length === 1) {
          id = pendingList[0].id;
        } else {
          await sendTelegramMessage({
            chatId: params.chatId,
            parseMode: 'HTML',
            replyToMessageId,
            text:
              pendingList.length > 1
                ? `⚠️ Multiple campaigns pending approval. Specify ID:\n${pendingList.map((c) => `• <code>/promoapprove ${escapeHtml(c.id)}</code> — ${escapeHtml(c.title)}`).join('\n')}`
                : '⚠️ <b>Usage:</b> <code>/promoapprove &lt;campaign_id&gt;</code>\nRun <code>/promocampaigns</code> to list campaign IDs.',
          });
          return { handled: true, reason: 'promoapprove_usage', command: cmd };
        }
      }

      const approved = await approveAutoPromoCampaign(id, true, { label: actor.actorLabel });
      if (!approved.ok) {
        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          replyToMessageId,
          text: `❌ <b>Approval Failed</b>\n${escapeHtml(approved.error)}`,
        });
        return { handled: true, reason: 'promoapprove_failed', command: cmd };
      }

      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: [
          '✅ <b>Campaign Approved &amp; Activated</b>',
          '',
          `• Campaign ID: <code>${escapeHtml(approved.campaign.id)}</code>`,
          `• Title: <b>${escapeHtml(approved.campaign.title)}</b>`,
          `• Status: <b>${approved.campaign.status.toUpperCase()}</b>`,
          '',
          `Run <code>/promonow ${escapeHtml(approved.campaign.id)}</code> or tap below to deliver immediately to eligible verified groups.`,
        ].join('\n'),
        replyMarkup: {
          inline_keyboard: [[{ text: '🚀 Run /promonow Now', callback_data: `ap:run:${approved.campaign.id}` }]],
        },
      });
      return { handled: true, reason: 'promoapprove_ok', command: cmd };
    }

    case 'promoreject': {
      const id = params.args[0]?.trim();
      if (!id) {
        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          replyToMessageId,
          text: '⚠️ <b>Usage:</b> <code>/promoreject &lt;campaign_id&gt; [reason]</code>',
        });
        return { handled: true, reason: 'promoreject_usage', command: cmd };
      }
      const reason = params.args.slice(1).join(' ').trim() || 'Rejected via Telegram admin review.';
      const rejected = await rejectAutoPromoCampaign(id, reason, { label: actor.actorLabel });
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: rejected.ok
          ? `❌ <b>Campaign Rejected</b>\n• Campaign ID: <code>${escapeHtml(rejected.campaign.id)}</code>\n• Reason: <i>${escapeHtml(rejected.campaign.rejectionReason || reason)}</i>`
          : `⚠️ ${escapeHtml(rejected.error)}`,
      });
      return { handled: true, reason: rejected.ok ? 'promoreject_ok' : 'promoreject_failed', command: cmd };
    }

    case 'promopause':
    case 'promoresume': {
      const id = params.args[0]?.trim();
      if (!id) {
        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          replyToMessageId,
          text: `⚠️ <b>Usage:</b> <code>/${cmd} &lt;campaign_id&gt;</code>`,
        });
        return { handled: true, reason: `${cmd}_usage`, command: cmd };
      }
      const action = cmd === 'promopause' ? 'pause' : 'resume';
      const result = await setAutoPromoCampaignAction(id, action, {
        label: actor.actorLabel,
        isOwner: actor.isOwner,
      });
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: result.ok && result.campaign
          ? `✅ Campaign <code>${escapeHtml(result.campaign.id)}</code> is now <b>${result.campaign.status.toUpperCase()}</b>.`
          : `⚠️ ${escapeHtml(!result.ok ? result.error : 'Update failed.')}`,
      });
      return { handled: true, reason: `${cmd}_done`, command: cmd };
    }

    case 'promoimport': {
      const forceNew = params.args[0]?.toLowerCase() === 'force';
      const imported = await importLegacyPromoAsPendingDraft({ label: actor.actorLabel }, { forceNew });
      if (!imported.ok) {
        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          replyToMessageId,
          text: `⚠️ <b>Legacy Import Unavailable</b>\n${escapeHtml(imported.error)}`,
        });
        return { handled: true, reason: 'promoimport_failed', command: cmd };
      }
      const c = imported.campaign;
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: [
          imported.alreadyImported
            ? 'ℹ️ <b>Legacy /setpromo Template Already Migrated</b>'
            : '📥 <b>Legacy /setpromo Template Imported</b>',
          '',
          `• Campaign ID: <code>${escapeHtml(c.id)}</code>`,
          `• Title: <b>${escapeHtml(c.title)}</b>`,
          `• Status: <b>${c.status.toUpperCase()}</b> (${c.approvedByOwner ? 'Approved' : 'Awaiting Approval'})`,
          `• Validation: <b>${imported.validation.valid ? '✅ Valid' : '❌ Needs Fix'}</b>`,
          '',
          c.approvedByOwner
            ? `Run <code>/promonow ${escapeHtml(c.id)}</code> to deliver now.`
            : `Approve with <code>/promoapprove ${escapeHtml(c.id)}</code> or tap below before running <code>/promonow</code>.`,
        ].join('\n'),
        replyMarkup: buildCampaignControlKeyboard(c),
      });
      return { handled: true, reason: 'promoimport_ok', command: cmd };
    }

    case 'promoretries': {
      const runFlag = params.args[0]?.toLowerCase() === 'run';
      if (runFlag) {
        const stats = await processPendingAutoPromoRetries({ ignoreQuietHours: true });
        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          replyToMessageId,
          text: [
            '🔄 <b>Flood-Limit Retry Queue Processed</b>',
            '',
            `• Processed: <b>${stats.processed}</b>`,
            `• Sent: <b>${stats.sent}</b> · Failed: <b>${stats.failed}</b> · Skipped: <b>${stats.skipped}</b> · Rescheduled: <b>${stats.rescheduled}</b>`,
          ].join('\n'),
        });
        return { handled: true, reason: 'promoretries_run', command: cmd };
      }
      const history = await getDeliveryHistory();
      const pendingItems = history.filter((h) => h.status === 'pending');
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text:
          pendingItems.length === 0
            ? '✅ <b>No pending flood-limit retries in queue.</b>'
            : [
                `⏳ <b>PENDING FLOOD RETRIES (${pendingItems.length})</b>`,
                '',
                ...pendingItems.slice(0, 12).map(
                  (h) =>
                    `• <code>${escapeHtml(h.campaignId)}</code> → <b>${escapeHtml(h.groupTitle)}</b> (Attempt #${h.attempt}${h.retryAfterAt ? ` · Retry: ${escapeHtml(formatTimestampInTimezone(h.retryAfterAt, config.timezone))}` : ''})`
                ),
                '',
                '<i>Run <code>/promoretries run</code> to process all due retries immediately.</i>',
              ].join('\n'),
      });
      return { handled: true, reason: 'promoretries_ok', command: cmd };
    }

    case 'promotime': {
      const intervalArg = params.args[0]?.trim().toLowerCase();
      const tzArg = params.args[1]?.trim();
      if (!intervalArg) {
        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          replyToMessageId,
          text: [
            '⏱️ <b>Auto Promotion Schedule Configuration</b>',
            `• Current Interval: <b>${config.intervalMinutes} minutes</b>`,
            `• Timezone: <code>${escapeHtml(config.timezone)}</code>`,
            '',
            'Usage: <code>/promotime 60m Asia/Kolkata</code> or <code>/promotime 4h UTC</code> (min 15m)',
          ].join('\n'),
        });
        return { handled: true, reason: 'promotime_usage', command: cmd };
      }

      const mMatch = intervalArg.match(/^(\d+)(m|min|h|hr|hrs|d)?$/i);
      if (!mMatch) {
        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          replyToMessageId,
          text: '⚠️ Invalid interval. Example: <code>/promotime 30m</code>, <code>/promotime 3h Asia/Kolkata</code>.',
        });
        return { handled: true, reason: 'promotime_invalid', command: cmd };
      }
      const num = Number(mMatch[1]);
      const unit = (mMatch[2] || 'm').toLowerCase();
      const minutes = unit.startsWith('d') ? num * 1440 : unit.startsWith('h') ? num * 60 : num;
      if (minutes < 15 || minutes > 10080) {
        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          replyToMessageId,
          text: '⚠️ Interval must be between <b>15 minutes</b> and <b>7 days (10080m)</b> to prevent spamming.',
        });
        return { handled: true, reason: 'promotime_bounds', command: cmd };
      }
      if (tzArg && !isValidTimezone(tzArg)) {
        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          replyToMessageId,
          text: `⚠️ Invalid IANA timezone <code>${escapeHtml(tzArg)}</code>. Example: <code>Asia/Kolkata</code> or <code>UTC</code>.`,
        });
        return { handled: true, reason: 'promotime_invalid_tz', command: cmd };
      }

      const next = await saveAutoPromoConfig(
        {
          intervalMinutes: minutes,
          timezone: tzArg || config.timezone,
          nextRunAt: config.enabled && !config.emergencyStop ? new Date(Date.now() + minutes * 60_000).toISOString() : null,
        },
        { label: actor.actorLabel }
      );

      await writeAuditLog({
        actorEmail: actor.actorLabel,
        action: 'auto_promo_schedule_updated',
        targetType: 'auto_promo',
        status: 'success',
        details: { intervalMinutes: next.intervalMinutes, timezone: next.timezone },
      }).catch(() => {});

      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: `✅ <b>Schedule Updated</b>\n• Interval: <b>${next.intervalMinutes} min</b>\n• Timezone: <code>${escapeHtml(next.timezone)}</code>`,
      });
      return { handled: true, reason: 'promotime_ok', command: cmd };
    }

    case 'promogroups': {
      const verifyLive = params.args[0]?.toLowerCase() === 'verify';
      const groupReports = await getAutoPromoGroupReports(verifyLive);
      const eligible = groupReports.filter((g) => g.eligibleNow);
      const blockedOrOptOut = groupReports.filter((g) => !g.eligibleNow);

      const lines = [
        `📋 <b>CONNECTED VERIFIED PROMO GROUPS (${groupReports.length})</b>`,
        `✅ Eligible Now: <b>${eligible.length}</b> · ⛔ Excluded: <b>${blockedOrOptOut.length}</b>`,
        '',
        ...groupReports.slice(0, 20).map((g) => {
          const icon = g.eligibleNow ? '🟢' : g.promoOptOut ? '🔕' : '⚠️';
          return `${icon} <b>${escapeHtml(g.title)}</b> [${escapeHtml(g.category)}] — <i>${escapeHtml(g.eligibilityReason)}</i> (Today: ${g.todayPromoCount}/${config.maxPromosPerGroupPerDay})`;
        }),
      ];
      if (groupReports.length > 20) {
        lines.push('', `<i>Showing top 20 of ${groupReports.length} groups. Open dashboard for full selector.</i>`);
      }
      lines.push('', '<i>Run <code>/promogroups verify</code> to re-check live Telegram API send permissions.</i>');

      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: lines.join('\n'),
      });
      return { handled: true, reason: 'promogroups_ok', command: cmd };
    }

    case 'promosettings': {
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text: [
          '⚙️ <b>AUTO PROMOTION PRO — CONTROL SETTINGS</b>',
          '',
          `• Global Status: <b>${config.emergencyStop ? '🛑 EMERGENCY STOP' : config.enabled ? '🟢 ENABLED' : '🔴 DISABLED'}</b>`,
          `• Schedule: <b>Every ${config.intervalMinutes} min</b> (${escapeHtml(config.timezone)})`,
          `• Quiet Hours: <b>${config.quietHoursEnabled ? `ON (${config.quietStartHour}:00–${config.quietEndHour}:00)` : 'OFF'}</b>`,
          `• Frequency Caps: <b>${config.minMinutesBetweenSameGroup}m cooldown · max ${config.maxPromosPerGroupPerDay}/day</b>`,
          `• Welcome Promo: <b>${config.welcomePromoEnabled ? 'ON' : 'OFF'}</b>`,
          `• Admin Campaign Mgmt Grant: <b>${config.allowAdminsManageCampaigns ? 'GRANTED' : 'OWNER ONLY'}</b>`,
        ].join('\n'),
        replyMarkup: buildPromoSettingsKeyboard(config),
      });
      return { handled: true, reason: 'promosettings_ok', command: cmd };
    }

    case 'promologs': {
      const history = await getDeliveryHistory();
      const recent = history.slice(0, 15);
      await sendTelegramMessage({
        chatId: params.chatId,
        parseMode: 'HTML',
        replyToMessageId,
        text:
          recent.length === 0
            ? '📜 <b>Auto Promotion Logs</b>\n<i>No promotion deliveries recorded yet.</i>'
            : [
                `📜 <b>RECENT AUTO PROMOTION LOGS (${recent.length})</b>`,
                '',
                ...recent.map((h) => {
                  const badge =
                    h.status === 'sent'
                      ? '✅ SENT'
                      : h.status === 'pending'
                        ? '⏳ RETRY'
                        : h.status === 'skipped'
                          ? '⏭️ SKIP'
                          : '❌ FAIL';
                  const ts = new Date(h.createdAt).toISOString().slice(11, 19);
                  return `${badge} <code>${ts}</code> · <code>${escapeHtml(h.campaignId)}</code> · <b>${escapeHtml(h.groupTitle)}</b>${h.errorMessage ? ` — <i>${escapeHtml(h.errorMessage.slice(0, 60))}</i>` : ''}`;
                }),
              ].join('\n'),
      });
      return { handled: true, reason: 'promologs_ok', command: cmd };
    }

    default:
      return { handled: false, reason: 'unknown_auto_promo_cmd', command: cmd };
  }
}

function buildPromoSettingsKeyboard(config: AutoPromoConfig, pendingCampaignId?: string) {
  const rows: Array<Array<{ text: string; callback_data: string }>> = [
    [
      {
        text: config.enabled ? '🔴 Turn Auto Promo OFF' : '🟢 Turn Auto Promo ON',
        callback_data: 'ap:toggle',
      },
      {
        text: config.emergencyStop ? '✅ Clear Emergency Stop' : '🛑 Emergency Stop',
        callback_data: 'ap:estop',
      },
    ],
    [
      { text: `🌙 Quiet Hours: ${config.quietHoursEnabled ? 'ON' : 'OFF'}`, callback_data: 'ap:quiet' },
      { text: `👋 Welcome Promo: ${config.welcomePromoEnabled ? 'ON' : 'OFF'}`, callback_data: 'ap:welcome' },
    ],
  ];
  if (pendingCampaignId) {
    rows.push([
      { text: `✅ Approve Pending (${pendingCampaignId})`, callback_data: `ap:approve:${pendingCampaignId}` },
    ]);
  }
  rows.push([{ text: '🚀 Run Promotion Cycle Now', callback_data: 'ap:runnow' }]);
  return { inline_keyboard: rows };
}

export async function handleAutoPromoCallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; reason: string }> {
  const data = callback.data || '';
  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  if (!data.startsWith('ap:') || !chatId || !messageId) {
    return { handled: false, reason: 'not_ap_callback' };
  }

  const parts = data.split(':');
  const action = parts[1];
  const targetId = parts.slice(2).join(':');

  if (action === 'optout') {
    const targetChatId = targetId || String(chatId);
    const [actor, member] = await Promise.all([
      checkTelegramPromoActor(callback.from.id, callback.from.username),
      getTelegramChatMember(targetChatId, callback.from.id),
    ]);
    const isGroupAdmin =
      member.ok && (member.member.status === 'creator' || member.member.status === 'administrator');
    if (!actor.isOwner && !isGroupAdmin) {
      await answerTelegramCallbackQuery(callback.id, 'Group admins only.', true);
      return { handled: true, reason: 'ap_optout_denied' };
    }
    const res = await setGroupPromoOptOut(targetChatId, true, actor.actorLabel);
    await answerTelegramCallbackQuery(
      callback.id,
      res.ok ? 'Opted out of automated promotions.' : res.error,
      true
    );
    return { handled: true, reason: 'ap_optout_done' };
  }

  const actor = await checkTelegramPromoActor(callback.from.id, callback.from.username);
  if (!actor.isOwner) {
    await answerTelegramCallbackQuery(callback.id, 'Restricted strictly to Bot Owner.', true);
    return { handled: true, reason: 'ap_owner_denied' };
  }

  const cfg = await getAutoPromoConfig();

  if (action === 'toggle') {
    const nextEnabled = !cfg.enabled;
    if (!nextEnabled) abortRunningAutoPromoImmediately();
    const next = await saveAutoPromoConfig(
      {
        enabled: nextEnabled,
        emergencyStop: nextEnabled ? false : cfg.emergencyStop,
        nextRunAt: nextEnabled ? new Date(Date.now() + cfg.intervalMinutes * 60_000).toISOString() : null,
      },
      { label: actor.actorLabel }
    );
    await syncLegacyPromoEnabledFlag(nextEnabled, actor.actorLabel);
    await answerTelegramCallbackQuery(callback.id, nextEnabled ? 'Auto Promo ENABLED' : 'Auto Promo DISABLED');
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: `⚙️ <b>AUTO PROMOTION PRO</b>\nStatus updated to: <b>${next.enabled ? '🟢 ENABLED' : '🔴 DISABLED'}</b>\nInterval: <b>${next.intervalMinutes}m</b>`,
      replyMarkup: buildPromoSettingsKeyboard(next),
    });
    return { handled: true, reason: 'ap_toggle' };
  }

  if (action === 'estop') {
    const nextStop = !cfg.emergencyStop;
    if (nextStop) abortRunningAutoPromoImmediately();
    const next = await saveAutoPromoConfig(
      {
        emergencyStop: nextStop,
        enabled: nextStop ? false : cfg.enabled,
        nextRunAt: null,
      },
      { label: actor.actorLabel }
    );
    await answerTelegramCallbackQuery(
      callback.id,
      nextStop ? 'EMERGENCY STOP ACTIVATED' : 'Emergency stop cleared',
      true
    );
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: `⚙️ <b>AUTO PROMOTION PRO</b>\nStatus: <b>${next.emergencyStop ? '🛑 EMERGENCY STOP ACTIVE' : '🔴 Ready (Disabled)'}</b>`,
      replyMarkup: buildPromoSettingsKeyboard(next),
    });
    return { handled: true, reason: 'ap_estop' };
  }

  if (action === 'quiet' || action === 'welcome') {
    const patch =
      action === 'quiet'
        ? { quietHoursEnabled: !cfg.quietHoursEnabled }
        : { welcomePromoEnabled: !cfg.welcomePromoEnabled };
    const next = await saveAutoPromoConfig(patch, { label: actor.actorLabel });
    await answerTelegramCallbackQuery(callback.id, 'Setting updated.');
    await editTelegramMessageText({
      chatId,
      messageId,
      parseMode: 'HTML',
      text: `⚙️ <b>AUTO PROMOTION PRO</b>\n• Quiet Hours: <b>${next.quietHoursEnabled ? 'ON' : 'OFF'}</b>\n• Welcome Promo: <b>${next.welcomePromoEnabled ? 'ON' : 'OFF'}</b>`,
      replyMarkup: buildPromoSettingsKeyboard(next),
    });
    return { handled: true, reason: `ap_${action}` };
  }

  if (action === 'import') {
    const imported = await importLegacyPromoAsPendingDraft({ label: actor.actorLabel });
    if (!imported.ok) {
      await answerTelegramCallbackQuery(callback.id, imported.error, true);
      return { handled: true, reason: 'ap_import_failed' };
    }
    await answerTelegramCallbackQuery(callback.id, `Imported ${imported.campaign.id}`);
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: [
        '📥 <b>Legacy /setpromo Template Imported</b>',
        `• Campaign ID: <code>${escapeHtml(imported.campaign.id)}</code>`,
        `• Title: <b>${escapeHtml(imported.campaign.title)}</b>`,
        `• Status: <b>${imported.campaign.status.toUpperCase()}</b>`,
      ].join('\n'),
      replyMarkup: buildCampaignControlKeyboard(imported.campaign),
    });
    return { handled: true, reason: 'ap_import_ok' };
  }

  if (action === 'approve' && targetId) {
    const approved = await approveAutoPromoCampaign(targetId, true, { label: actor.actorLabel });
    if (!approved.ok) {
      await answerTelegramCallbackQuery(callback.id, approved.error.slice(0, 180), true);
      return { handled: true, reason: 'ap_approve_failed' };
    }
    await answerTelegramCallbackQuery(callback.id, `Approved & activated ${approved.campaign.id}`);
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: [
        '✅ <b>Campaign Approved &amp; Activated</b>',
        `• Campaign ID: <code>${escapeHtml(approved.campaign.id)}</code>`,
        `• Title: <b>${escapeHtml(approved.campaign.title)}</b>`,
        `• Ready for <code>/promonow ${escapeHtml(approved.campaign.id)}</code>.`,
      ].join('\n'),
      replyMarkup: buildCampaignControlKeyboard(approved.campaign),
    });
    return { handled: true, reason: 'ap_approve_ok' };
  }

  if (action === 'reject' && targetId) {
    const rejected = await rejectAutoPromoCampaign(targetId, 'Rejected via Telegram inline button.', {
      label: actor.actorLabel,
    });
    if (!rejected.ok) {
      await answerTelegramCallbackQuery(callback.id, rejected.error.slice(0, 180), true);
      return { handled: true, reason: 'ap_reject_failed' };
    }
    await answerTelegramCallbackQuery(callback.id, `Rejected ${rejected.campaign.id}`);
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `❌ <b>Campaign Rejected</b>\n• Campaign ID: <code>${escapeHtml(rejected.campaign.id)}</code>`,
    });
    return { handled: true, reason: 'ap_reject_ok' };
  }

  if ((action === 'pause' || action === 'resume') && targetId) {
    const res = await setAutoPromoCampaignAction(targetId, action, {
      label: actor.actorLabel,
      isOwner: true,
    });
    if (!res.ok || !res.campaign) {
      await answerTelegramCallbackQuery(callback.id, !res.ok ? res.error.slice(0, 180) : 'Action failed.', true);
      return { handled: true, reason: `ap_${action}_failed` };
    }
    await answerTelegramCallbackQuery(callback.id, `Campaign ${action}d.`);
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: `✅ Campaign <code>${escapeHtml(res.campaign.id)}</code> updated to <b>${res.campaign.status.toUpperCase()}</b>.`,
      replyMarkup: buildCampaignControlKeyboard(res.campaign),
    });
    return { handled: true, reason: `ap_${action}_ok` };
  }

  if (action === 'runnow' || (action === 'run' && targetId)) {
    await answerTelegramCallbackQuery(callback.id, 'Starting promotion cycle...');
    const res = await runAutoPromoCycle({
      trigger: 'manual',
      actorLabel: actor.actorLabel,
      campaignId: action === 'run' ? targetId : undefined,
      ignoreQuietHours: true,
    });
    const formatted = formatCycleResultForTelegram(res);
    await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      text: formatted.text,
      replyMarkup: formatted.replyMarkup,
    });
    return { handled: true, reason: action === 'run' ? 'ap_run_campaign' : 'ap_runnow' };
  }

  return { handled: false, reason: 'unknown_ap_callback' };
}

// ============================================================
// Express REST API Routes (Owner & Permitted Admin Guarded)
// ============================================================

const campaignSchema = z.object({
  title: z.string().trim().min(2).max(120),
  text: z.string().trim().min(4).max(3800),
  imageUrl: z.string().trim().max(1000).nullable().optional(),
  buttons: z
    .array(
      z.object({
        text: z.string().trim().max(64),
        url: z.string().trim().max(500),
      })
    )
    .max(6)
    .optional(),
  categoryFilter: z.string().trim().max(60).optional(),
  targetGroupIds: z.array(z.number().int().positive()).max(500).optional(),
  startAt: z.string().nullable().optional(),
  expiresAt: z.string().nullable().optional(),
  source: z.enum(['manual', 'ai_draft', 'telegram', 'legacy_setpromo']).optional(),
  approveAndActivate: z.boolean().optional(),
});

const settingsSchema = z.object({
  intervalMinutes: z.number().int().min(15).max(10080).optional(),
  timezone: z.string().trim().min(2).max(60).optional(),
  quietHoursEnabled: z.boolean().optional(),
  quietStartHour: z.number().int().min(0).max(23).optional(),
  quietEndHour: z.number().int().min(0).max(23).optional(),
  minMinutesBetweenSameGroup: z.number().int().min(15).max(10080).optional(),
  maxPromosPerGroupPerDay: z.number().int().min(1).max(24).optional(),
  welcomePromoEnabled: z.boolean().optional(),
  welcomeCampaignId: z.string().nullable().optional(),
  allowAdminsManageCampaigns: z.boolean().optional(),
});

export function registerAutoPromoRoutes(app: express.Express): void {
  // Dashboard state for Owner or Authorized Admins
  app.get('/api/auto-promo/state', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const verifyLive = String(req.query.verify || '').toLowerCase() === 'true';
      const state = await getAutoPromoDashboardState(verifyLive);
      const isOwner = isWebPlatformOwner(req.profile);
      const canManageCampaigns = isOwner || state.config.allowAdminsManageCampaigns;
      res.json({
        ok: true,
        permissions: {
          isOwner,
          canManageCampaigns,
          ownerEmailHint: getConfiguredOwnerEmail(),
        },
        ...state,
      });
    } catch (err) {
      console.error('[AutoPromoPro] GET /api/auto-promo/state error:', err);
      res.status(500).json({ error: 'Unable to load Auto Promotion Pro state.' });
    }
  });

  // Owner-Only: Global ON/OFF switch
  app.post('/api/auto-promo/toggle', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    if (!isWebPlatformOwner(req.profile)) {
      res.status(403).json({
        error: 'Only the Platform Owner can enable or disable global Auto Promotion.',
      });
      return;
    }
    const enabled = Boolean(req.body?.enabled);
    if (!enabled) abortRunningAutoPromoImmediately();

    const current = await getAutoPromoConfig();
    const next = await saveAutoPromoConfig(
      {
        enabled,
        emergencyStop: enabled ? false : current.emergencyStop,
        nextRunAt: enabled ? new Date(Date.now() + current.intervalMinutes * 60_000).toISOString() : null,
      },
      { uid: req.profile!.uid, label: req.profile!.email }
    );
    await syncLegacyPromoEnabledFlag(enabled, req.profile!.email);
    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: enabled ? 'auto_promo_enabled' : 'auto_promo_disabled',
      targetType: 'auto_promo',
      status: 'success',
      details: { via: 'web_dashboard' },
    }).catch(() => {});

    res.json({ ok: true, config: next });
  });

  // Owner-Only: Emergency Stop
  app.post('/api/auto-promo/emergency-stop', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    if (!isWebPlatformOwner(req.profile)) {
      res.status(403).json({ error: 'Only the Platform Owner may activate or clear Emergency Stop.' });
      return;
    }
    const active = req.body?.active !== false;
    if (active) abortRunningAutoPromoImmediately();

    const next = await saveAutoPromoConfig(
      {
        emergencyStop: active,
        enabled: active ? false : (await getAutoPromoConfig()).enabled,
        nextRunAt: null,
      },
      { uid: req.profile!.uid, label: req.profile!.email }
    );
    if (active) await syncLegacyPromoEnabledFlag(false, req.profile!.email);

    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: active ? 'auto_promo_emergency_stop' : 'auto_promo_emergency_cleared',
      targetType: 'auto_promo',
      status: 'success',
    }).catch(() => {});

    res.json({ ok: true, config: next });
  });

  // Owner-Only: Update global schedule, quiet hours, caps, welcome promo & admin permissions
  app.put('/api/auto-promo/settings', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    if (!isWebPlatformOwner(req.profile)) {
      res.status(403).json({
        error: 'Only the Platform Owner can change global schedule and safety settings.',
      });
      return;
    }
    const parsed = settingsSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings.' });
      return;
    }
    if (parsed.data.timezone && !isValidTimezone(parsed.data.timezone)) {
      res.status(400).json({ error: `Invalid IANA timezone "${parsed.data.timezone}".` });
      return;
    }
    const current = await getAutoPromoConfig();
    const interval = parsed.data.intervalMinutes ?? current.intervalMinutes;
    const next = await saveAutoPromoConfig(
      {
        ...parsed.data,
        nextRunAt:
          current.enabled && !current.emergencyStop
            ? new Date(Date.now() + interval * 60_000).toISOString()
            : null,
      },
      { uid: req.profile!.uid, label: req.profile!.email }
    );
    await writeAuditLog({
      actorUid: req.profile!.uid,
      actorEmail: req.profile!.email,
      action: 'auto_promo_settings_updated',
      targetType: 'auto_promo',
      status: 'success',
      details: parsed.data,
    }).catch(() => {});
    res.json({ ok: true, config: next });
  });

  // Owner-Only: Run promotion cycle immediately (all active or specific campaignId)
  app.post('/api/auto-promo/run-now', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    if (!isWebPlatformOwner(req.profile)) {
      res.status(403).json({ error: 'Only the Platform Owner can trigger an immediate delivery cycle.' });
      return;
    }
    const campaignId = typeof req.body?.campaignId === 'string' ? req.body.campaignId.trim() : undefined;
    const result = await runAutoPromoCycle({
      trigger: 'manual',
      actorLabel: req.profile!.email,
      actorUid: req.profile!.uid,
      campaignId: campaignId || undefined,
      ignoreQuietHours: true,
    });
    res.status(result.ok ? 200 : 400).json(result);
  });

  // Owner-Only: Process due flood-limit retries immediately
  app.post('/api/auto-promo/retries/process', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    if (!isWebPlatformOwner(req.profile)) {
      res.status(403).json({ error: 'Only the Platform Owner can process flood retries.' });
      return;
    }
    const result = await processPendingAutoPromoRetries({ ignoreQuietHours: true });
    res.json({ ok: true, ...result });
  });

  // Owner OR Permitted Admin: Trigger automatic legacy migration check
  app.post('/api/auto-promo/migrate-legacy', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const isOwner = isWebPlatformOwner(req.profile);
    const config = await getAutoPromoConfig();
    if (!isOwner && !config.allowAdminsManageCampaigns) {
      res.status(403).json({ error: 'Admin campaign management permission not granted by Owner.' });
      return;
    }
    const result = await ensureLegacyPromoMigrated({
      trigger: 'manual_api',
      actorUid: req.profile!.uid,
      actorLabel: req.profile!.email,
    });
    res.json({ ok: true, ...result });
  });

  // Owner OR Permitted Admin: Create campaign
  app.post('/api/auto-promo/campaigns', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const isOwner = isWebPlatformOwner(req.profile);
    const config = await getAutoPromoConfig();
    if (!isOwner && !config.allowAdminsManageCampaigns) {
      res.status(403).json({
        error: 'Campaign management is restricted to Owner. Ask Owner to grant admin permission.',
      });
      return;
    }
    const parsed = campaignSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid campaign payload.' });
      return;
    }

    const created = await createAutoPromoCampaign(parsed.data, {
      uid: req.profile!.uid,
      label: req.profile!.email,
      isOwner,
      autoApproveIfOwner: Boolean(isOwner && parsed.data.approveAndActivate),
    });
    if (!created.ok) {
      res.status(400).json({ error: created.error, validation: created.validation });
      return;
    }
    res.status(201).json({ ok: true, campaign: created.campaign });
  });

  // Owner OR Permitted Admin: Validate campaign payload or existing campaign
  app.post('/api/auto-promo/campaigns/:id/validate', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const [config, list] = await Promise.all([getAutoPromoConfig(), readRawAutoPromoCampaigns()]);
    const camp = list.find((c) => c.id === req.params.id);
    if (!camp) {
      res.status(404).json({ error: 'Campaign not found.' });
      return;
    }
    const validation = validateAutoPromoCampaignInput(
      {
        title: camp.title,
        text: camp.text,
        imageUrl: camp.imageUrl,
        buttons: camp.buttons,
        startAt: camp.startAt,
        expiresAt: camp.expiresAt,
        targetGroupIds: camp.targetGroupIds,
      },
      config.timezone
    );
    res.json({ ok: true, campaignId: camp.id, validation });
  });

  // Owner OR Permitted Admin: Edit campaign
  app.patch('/api/auto-promo/campaigns/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const isOwner = isWebPlatformOwner(req.profile);
    const config = await getAutoPromoConfig();
    if (!isOwner && !config.allowAdminsManageCampaigns) {
      res.status(403).json({ error: 'Admin campaign management permission not granted by Owner.' });
      return;
    }
    const parsed = campaignSchema.partial().safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid campaign update.' });
      return;
    }
    const updated = await updateAutoPromoCampaign(req.params.id, parsed.data, {
      uid: req.profile!.uid,
      label: req.profile!.email,
      isOwner,
    });
    if (!updated.ok) {
      res.status(400).json({ error: updated.error, validation: updated.validation });
      return;
    }
    res.json({ ok: true, campaign: updated.campaign });
  });

  // Owner-Only: Preview & Approve Campaign before activation (runs validation first)
  app.post('/api/auto-promo/campaigns/:id/approve', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    if (!isWebPlatformOwner(req.profile)) {
      res.status(403).json({ error: 'Only the Platform Owner can approve promotion campaigns.' });
      return;
    }
    const activateNow = req.body?.activate !== false;
    const approved = await approveAutoPromoCampaign(req.params.id, activateNow, {
      uid: req.profile!.uid,
      label: req.profile!.email,
    });
    if (!approved.ok) {
      res.status(approved.validation ? 400 : 404).json({ error: approved.error, validation: approved.validation });
      return;
    }
    res.json({ ok: true, campaign: approved.campaign });
  });

  // Owner-Only: Reject Campaign with review reason
  app.post('/api/auto-promo/campaigns/:id/reject', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    if (!isWebPlatformOwner(req.profile)) {
      res.status(403).json({ error: 'Only the Platform Owner can reject promotion campaigns.' });
      return;
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
    const rejected = await rejectAutoPromoCampaign(req.params.id, reason, {
      uid: req.profile!.uid,
      label: req.profile!.email,
    });
    if (!rejected.ok) {
      res.status(404).json({ error: rejected.error });
      return;
    }
    res.json({ ok: true, campaign: rejected.campaign });
  });

  // Owner OR Permitted Admin: Pause / Resume / Delete
  app.post('/api/auto-promo/campaigns/:id/:action', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const action = req.params.action;
    if (action !== 'pause' && action !== 'resume' && action !== 'delete') {
      res.status(400).json({ error: 'Unsupported campaign action.' });
      return;
    }
    const isOwner = isWebPlatformOwner(req.profile);
    const config = await getAutoPromoConfig();
    if (!isOwner && !config.allowAdminsManageCampaigns) {
      res.status(403).json({ error: 'Admin campaign management permission not granted by Owner.' });
      return;
    }
    const result = await setAutoPromoCampaignAction(req.params.id, action, {
      uid: req.profile!.uid,
      label: req.profile!.email,
      isOwner,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  // Owner OR Permitted Admin: Import legacy /setpromo message as pending_approval draft (deduplicated & validated)
  app.post('/api/auto-promo/import-legacy', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const isOwner = isWebPlatformOwner(req.profile);
    const config = await getAutoPromoConfig();
    if (!isOwner && !config.allowAdminsManageCampaigns) {
      res.status(403).json({ error: 'Admin campaign management permission not granted by Owner.' });
      return;
    }
    const forceNew = Boolean(req.body?.forceNew);
    const created = await importLegacyPromoAsPendingDraft(
      {
        uid: req.profile!.uid,
        label: req.profile!.email,
      },
      { forceNew }
    );
    if (!created.ok) {
      res.status(400).json({ error: created.error });
      return;
    }
    res.status(created.alreadyImported ? 200 : 201).json({
      ok: true,
      campaign: created.campaign,
      alreadyImported: created.alreadyImported,
      validation: created.validation,
      message: created.alreadyImported
        ? `Legacy /setpromo template is already migrated as campaign ${created.campaign.id} (${created.campaign.status}).`
        : `Legacy /setpromo template imported as pending draft ${created.campaign.id}. Review and approve it before sending.`,
    });
  });

  // Owner OR Permitted Admin: Generate AI Promotion Message Draft (always requires Owner approval)
  app.post('/api/auto-promo/ai-draft', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const isOwner = isWebPlatformOwner(req.profile);
    const config = await getAutoPromoConfig();
    if (!isOwner && !config.allowAdminsManageCampaigns) {
      res.status(403).json({ error: 'Admin campaign management permission not granted by Owner.' });
      return;
    }
    const topic = String(req.body?.topic || '').trim();
    if (topic.length < 3 || topic.length > 500) {
      res.status(400).json({ error: 'Provide a campaign topic (3-500 characters).' });
      return;
    }
    const aiRes = await generateAiPromoDraft({
      topic,
      tone: typeof req.body?.tone === 'string' ? req.body.tone : undefined,
      audience: typeof req.body?.audience === 'string' ? req.body.audience : undefined,
      ctaLabel: typeof req.body?.ctaLabel === 'string' ? req.body.ctaLabel : undefined,
    });
    if (!aiRes.ok) {
      res.status(502).json({ error: aiRes.error });
      return;
    }
    res.json(aiRes);
  });

  // Owner OR Permitted Admin: Toggle group Opt-Out
  app.post('/api/auto-promo/groups/:id/opt-out', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const isOwner = isWebPlatformOwner(req.profile);
    const config = await getAutoPromoConfig();
    if (!isOwner && !config.allowAdminsManageCampaigns) {
      res.status(403).json({ error: 'Admin campaign management permission not granted by Owner.' });
      return;
    }
    const groupId = Number(req.params.id);
    if (!Number.isInteger(groupId) || groupId <= 0) {
      res.status(400).json({ error: 'Invalid group ID.' });
      return;
    }
    const optOut = Boolean(req.body?.optOut);
    const updated = await setGroupPromoOptOut(groupId, optOut, req.profile!.email, req.profile!.uid);
    if (!updated.ok) {
      res.status(404).json({ error: updated.error });
      return;
    }
    res.json(updated);
  });
}
