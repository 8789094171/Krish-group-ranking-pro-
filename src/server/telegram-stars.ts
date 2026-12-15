/**
 * KRISH GROUP RANKING PRO — Official Telegram Stars (XTR) & Donations Engine
 * Handles /donate, /stars, pre_checkout_query, successful_payment, and /api/stars/* routes.
 */

import crypto from 'crypto';
import type { Express } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { telegramStarsPayments } from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import {
  answerPreCheckoutQuery,
  getVerifiedBotInfo,
  sendTelegramInvoice,
  sendTelegramMessage,
} from './telegram.ts';
import {
  activateMemberPaidSubscription,
  getPaidMembershipConfig,
} from './paid-membership.ts';
import { activatePromoPaymentOnConfirmedStars } from './telegram-ads-system.ts';

export const STARS_COMMAND_NAMES = new Set<string>(['donate', 'stars']);

export interface TelegramPreCheckoutQuery {
  id: string;
  from: {
    id: number;
    first_name?: string;
    username?: string;
  };
  currency: string;
  total_amount: number;
  invoice_payload: string;
}

export interface TelegramSuccessfulPayment {
  currency: string;
  total_amount: number;
  invoice_payload: string;
  telegram_payment_charge_id: string;
  provider_payment_charge_id?: string;
}

export async function createAndSendStarsInvoice(params: {
  chatId: string | number;
  starsAmount: number;
  title: string;
  telegramUserId?: string | null;
  telegramUsername?: string | null;
  userUid?: string | null;
  replyToMessageId?: number;
}) {
  const safeStars = Math.max(1, Math.min(50_000, Math.round(params.starsAmount)));
  const payload = `krish_xtr_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
  const cleanTitle = params.title.trim().slice(0, 32) || 'KRISH GROUP RANKING PRO Support';

  const [created] = await db
    .insert(telegramStarsPayments)
    .values({
      invoicePayload: payload,
      telegramUserId: params.telegramUserId || null,
      telegramUsername: params.telegramUsername || null,
      userUid: params.userUid || null,
      chatId: String(params.chatId),
      starsAmount: safeStars,
      currency: 'XTR',
      title: cleanTitle,
      status: 'pending',
    })
    .returning();

  const invoiceRes = await sendTelegramInvoice({
    chatId: params.chatId,
    title: cleanTitle,
    description: `Support KRISH GROUP RANKING PRO servers & development with ${safeStars} Telegram Stars (XTR).`,
    payload,
    starsAmount: safeStars,
    replyToMessageId: params.replyToMessageId,
  });

  if (!invoiceRes.ok) {
    await db
      .update(telegramStarsPayments)
      .set({ status: 'failed' })
      .where(eq(telegramStarsPayments.id, created.id));
    return {
      ok: false as const,
      error: invoiceRes.error,
      payment: { ...created, status: 'failed' },
    };
  }

  return {
    ok: true as const,
    messageId: invoiceRes.messageId,
    payment: created,
  };
}

export async function handleStarsBotCommand(params: {
  command: string;
  args: string[];
  message: BroadcastCommandMessage;
}): Promise<{ handled: boolean; replyText?: string; alreadySentMessageId?: number }> {
  const chat = params.message.chat;
  const from = params.message.from;
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';

  if (params.command === 'stars') {
    const [totals] = await db
      .select({
        confirmedStars: sql<number>`coalesce(sum(case when ${telegramStarsPayments.status} = 'paid' then ${telegramStarsPayments.starsAmount} else 0 end), 0)::int`,
        confirmedCount: sql<number>`count(*) filter (where ${telegramStarsPayments.status} = 'paid')::int`,
      })
      .from(telegramStarsPayments);

    const amountArg = Number(params.args[0]);
    if (Number.isInteger(amountArg) && amountArg >= 1 && amountArg <= 50_000) {
      // Allow /stars <amount> shorthand to dispatch invoice
    } else {
      return {
        handled: true,
        replyText: formatBotCard({
          theme: 'stars',
          title: 'Official Telegram Stars (XTR)',
          statusBadge: 'OFFICIAL XTR',
          lines: [
            `• Verified Stars Received: <b>${(totals?.confirmedStars ?? 0).toLocaleString()} ⭐</b> (${totals?.confirmedCount ?? 0} payments)`,
            '• Currency: <code>XTR</code> (Telegram Stars Native)',
            '',
            '<b>Send a Support Invoice:</b>',
            '• <code>/donate 50</code> — Send 50 ⭐ invoice',
            '• <code>/donate 100</code> — Send 100 ⭐ invoice',
            '• <code>/donate 500</code> — Send 500 ⭐ invoice',
          ],
          footer: 'Payments settle strictly upon Telegram pre_checkout_query + successful_payment.',
        }),
      };
    }
  }

  const requestedAmount = Number(params.args[0]);
  const starsAmount =
    Number.isInteger(requestedAmount) && requestedAmount >= 1 && requestedAmount <= 50_000
      ? requestedAmount
      : 100;

  if (isGroup && params.message.from?.id) {
    // Send Stars invoice in the group or direct to user; Telegram supports sendInvoice in both private & groups
  }

  const res = await createAndSendStarsInvoice({
    chatId: chat.id,
    starsAmount,
    title: `KRISH PRO ${starsAmount} Stars`,
    telegramUserId: from?.id ? String(from.id) : null,
    telegramUsername: from?.username || null,
    replyToMessageId: isGroup ? params.message.message_id : undefined,
  });

  if (!res.ok) {
    return {
      handled: true,
      replyText: formatBotCard({
        theme: 'error',
        title: 'Telegram Stars Invoice Failed',
        statusBadge: 'XTR ERROR',
        lines: [
          `• Reason: ${escapeHtml(res.error)}`,
          '<i>Ensure Stars payments are enabled for this bot in @BotFather and retry in private DM (/donate 100).</i>',
        ],
      }),
    };
  }

  return {
    handled: true,
    alreadySentMessageId: res.messageId,
  };
}

export async function handlePreCheckoutQueryUpdate(
  query: TelegramPreCheckoutQuery
): Promise<{ handled: boolean; reason: string }> {
  const payload = query.invoice_payload || '';
  const [record] = await db
    .select()
    .from(telegramStarsPayments)
    .where(eq(telegramStarsPayments.invoicePayload, payload))
    .limit(1);

  if (!record) {
    await answerPreCheckoutQuery({
      preCheckoutQueryId: query.id,
      ok: false,
      errorMessage: 'Invoice record not found or expired.',
    });
    return { handled: true, reason: 'pre_checkout_rejected_missing_invoice' };
  }

  if (query.currency !== 'XTR' || query.total_amount !== record.starsAmount) {
    await answerPreCheckoutQuery({
      preCheckoutQueryId: query.id,
      ok: false,
      errorMessage: 'Invoice currency or star amount mismatch.',
    });
    return { handled: true, reason: 'pre_checkout_rejected_mismatch' };
  }

  const approved = await answerPreCheckoutQuery({
    preCheckoutQueryId: query.id,
    ok: true,
  });
  return {
    handled: approved,
    reason: approved ? 'pre_checkout_approved' : 'pre_checkout_api_error',
  };
}

export async function handleSuccessfulPaymentMessage(params: {
  chatId: number | string;
  from?: { id: number; first_name?: string; username?: string };
  payment: TelegramSuccessfulPayment;
}): Promise<{ handled: boolean; reason: string }> {
  const p = params.payment;
  const now = new Date();

  const updated = await db
    .update(telegramStarsPayments)
    .set({
      status: 'paid',
      telegramUserId: params.from?.id ? String(params.from.id) : null,
      telegramUsername: params.from?.username || null,
      telegramPaymentChargeId: p.telegram_payment_charge_id,
      providerPaymentChargeId: p.provider_payment_charge_id || null,
      paidAt: now,
    })
    .where(eq(telegramStarsPayments.invoicePayload, p.invoice_payload))
    .returning();

  await writeAuditLog({
    action: 'telegram_stars_payment_paid',
    targetType: 'telegram_stars_payment',
    targetId: p.invoice_payload,
    status: 'success',
    details: {
      starsAmount: p.total_amount,
      currency: p.currency,
      chargeId: p.telegram_payment_charge_id,
      telegramUserId: params.from?.id ?? null,
    },
  }).catch(() => {});

  // Auto-activate paid member VIP subscription if payload is a plan purchase
  let activatedPlanSummary = '';
  if (params.from?.id && p.invoice_payload.startsWith('krish_sub_')) {
    try {
      const cfg = await getPaidMembershipConfig();
      const isYearly =
        p.invoice_payload.startsWith('krish_sub_yearly_') || p.total_amount >= cfg.yearlyStars;
      const planType = isYearly ? 'yearly' : 'monthly';
      const days = isYearly ? cfg.yearlyDays : cfg.monthlyDays;
      const subRes = await activateMemberPaidSubscription({
        user: params.from,
        planType,
        days,
        grantedBy: `telegram_stars_${p.telegram_payment_charge_id}`,
      });
      activatedPlanSummary = `• VIP Activated: <b>${escapeHtml(subRes.vipTier)}</b> (Valid until ${subRes.expiresAt.toUTCString()})`;
    } catch (subErr) {
      console.error('[Stars] Failed to activate paid VIP on successful_payment:', subErr);
    }
  }

  // Auto-activate Telegram Ads & Promotion subscription, campaign, or booking ONLY on confirmed Stars payment
  if (params.from?.id && p.invoice_payload.startsWith('krish_ads_')) {
    try {
      const promoRes = await activatePromoPaymentOnConfirmedStars({
        invoicePayload: p.invoice_payload,
        telegramUserId: String(params.from.id),
        username: params.from.username || null,
        starsAmount: p.total_amount,
        telegramPaymentChargeId: p.telegram_payment_charge_id,
      });
      if (promoRes.handled && promoRes.summary) {
        activatedPlanSummary = promoRes.summary;
      }
    } catch (promoErr) {
      console.error('[Stars] Failed to activate promo entitlement on successful_payment:', promoErr);
    }
  }

  const sender = params.from?.first_name
    ? escapeHtml(params.from.first_name)
    : 'Supporter';

  await sendTelegramMessage({
    chatId: params.chatId,
    parseMode: 'HTML',
    text: formatBotCard({
      theme: 'stars',
      title: activatedPlanSummary ? 'Paid VIP Membership Activated!' : 'Thank You! Stars Payment Confirmed',
      statusBadge: 'PAID',
      lines: [
        `• Supporter: <b>${sender}</b>`,
        `• Amount Confirmed: <b>${p.total_amount} ⭐ (${escapeHtml(p.currency)})</b>`,
        `• Telegram Charge ID: <code>${escapeHtml(p.telegram_payment_charge_id)}</code>`,
        updated[0] ? `• Receipt Reference: <code>#${updated[0].id}</code>` : '',
        activatedPlanSummary,
      ].filter(Boolean),
      footer: activatedPlanSummary
        ? 'All member features are now unlocked! Use /myplan anytime.'
        : 'Your support powers KRISH GROUP RANKING PRO infrastructure!',
    }),
  }).catch(() => {});

  return {
    handled: true,
    reason: activatedPlanSummary ? 'stars_subscription_activated' : 'stars_payment_recorded',
  };
}

export function registerStarsRoutes(app: Express) {
  app.get('/api/stars/plans', async (_req, res) => {
    try {
      const config = await getPaidMembershipConfig();
      res.json(config);
    } catch (error) {
      console.error('[Stars] Plans config error:', error);
      res.status(500).json({ error: 'Unable to load paid plan configuration.' });
    }
  });
  app.get('/api/stars/summary', async (_req, res) => {
    try {
      const [rows, botInfo] = await Promise.all([
        db
          .select()
          .from(telegramStarsPayments)
          .orderBy(desc(telegramStarsPayments.createdAt))
          .limit(50),
        getVerifiedBotInfo().catch(() => null),
      ]);

      let totalStarsConfirmed = 0;
      let confirmedCount = 0;
      let pendingCount = 0;
      for (const row of rows) {
        if (row.status === 'paid') {
          totalStarsConfirmed += row.starsAmount;
          confirmedCount++;
        } else if (row.status === 'pending') {
          pendingCount++;
        }
      }

      res.json({
        totalStarsConfirmed,
        confirmedCount,
        pendingCount,
        botUsername: botInfo?.username || null,
        payments: rows.map((r) => ({
          id: r.id,
          invoicePayload: r.invoicePayload,
          telegramUserId: r.telegramUserId,
          telegramUsername: r.telegramUsername,
          chatId: r.chatId,
          starsAmount: r.starsAmount,
          currency: r.currency,
          title: r.title,
          status: r.status,
          telegramPaymentChargeId: r.telegramPaymentChargeId,
          createdAt: r.createdAt.toISOString(),
          paidAt: r.paidAt ? r.paidAt.toISOString() : null,
        })),
      });
    } catch (error) {
      console.error('[Stars] Summary query failed:', error);
      res.status(500).json({ error: 'Unable to load Telegram Stars ledger.' });
    }
  });

  const createInvoiceSchema = z.object({
    chatId: z.string().trim().min(2).max(64),
    starsAmount: z.number().int().min(1).max(50_000),
    title: z.string().trim().min(2).max(32).optional(),
  });

  app.post('/api/stars/create-invoice', requireAuth, async (req: AuthRequest, res) => {
    const parsed = createInvoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invoice parameters.' });
      return;
    }

    if (!/^-?\d{3,20}$/.test(parsed.data.chatId)) {
      res.status(400).json({ error: 'Provide a valid numeric Telegram Chat/User ID.' });
      return;
    }

    // Regular users may only invoice themselves (matching linked telegramUserId or admin override)
    if (
      req.profile?.role !== 'admin' &&
      req.profile?.telegramUserId &&
      req.profile.telegramUserId !== parsed.data.chatId
    ) {
      res.status(403).json({
        error: 'Non-admin users can only dispatch Stars invoices to their own linked Telegram ID.',
      });
      return;
    }

    try {
      const result = await createAndSendStarsInvoice({
        chatId: parsed.data.chatId,
        starsAmount: parsed.data.starsAmount,
        title: parsed.data.title || 'KRISH GROUP RANKING PRO Support',
        telegramUserId: req.profile?.telegramUserId || parsed.data.chatId,
        telegramUsername: req.profile?.telegramHandle || null,
        userUid: req.profile?.uid || null,
      });

      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }

      res.status(201).json({
        message: `Official Telegram Stars invoice (${parsed.data.starsAmount} XTR) sent to chat ${parsed.data.chatId}.`,
        payment: result.payment,
      });
    } catch (error) {
      console.error('[Stars] Create invoice error:', error);
      res.status(500).json({ error: 'Unable to dispatch Telegram Stars invoice.' });
    }
  });
}
