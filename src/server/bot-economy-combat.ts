import crypto from 'crypto';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groupMembers,
  groupUserStats,
  telegramUsers,
  tgEconomyTransactions,
  tgGroupSocial,
  tgUserProfiles,
} from '../db/schema.ts';
import { calcLevelFromXp, ensureTgUserProfile } from './bot-ultimate-economy.ts';
import type { BroadcastCommandMessage as TelegramMessage } from './broadcast-commands.ts';
import { sendTelegramMessage } from './telegram.ts';

export const ECONOMY_COMBAT_COMMAND_NAMES = new Set<string>([
  'balance',
  'bal',
  'kill',
  'give',
]);

export const COMBAT_GAME_CONFIG = {
  killCooldownSeconds: 10,
  killRespawnSeconds: 300,
  killMinCoins: 180,
  killMaxCoins: 420,
  killMaxLevelBonusCoins: 180,
  killMinXp: 10,
  killMaxXp: 20,
  giveXpReward: 5,
  maxGiveAmount: 1_000_000_000,
} as const;

const COMBAT_SOCIAL_RECORD_TYPE = 'combat_profile';
const COMBAT_SOCIAL_CHAT_ID = 'global';
const COMBAT_SOCIAL_USER_B_ID = 'stats';

export interface CombatStateMetadata {
  deaths: number;
  isDead: boolean;
  deadUntilMs: number | null;
  lastKillAtMs: number | null;
  lastKillerId: string | null;
}

export interface CombatProfileSnapshot {
  kills: number;
  deaths: number;
  isDead: boolean;
  deadUntilMs: number | null;
  lastKillAtMs: number | null;
  lastKillerId: string | null;
}

export interface ResolvedTelegramTarget {
  ok: true;
  telegramUserId: string;
  firstName: string;
  lastName?: string | null;
  username?: string | null;
  profile: typeof tgUserProfiles.$inferSelect;
}

export type ResolveTargetFailure = {
  ok: false;
  reason: 'missing_target' | 'bot_target' | 'self_target' | 'not_found';
  errorMessage: string;
};

class TransactionAbortError extends Error {
  readonly code: string;
  readonly currentBalance?: number;
  readonly waitSeconds?: number;
  readonly targetName?: string;

  constructor(
    code: string,
    message: string,
    extra?: { currentBalance?: number; waitSeconds?: number; targetName?: string }
  ) {
    super(message);
    this.code = code;
    this.currentBalance = extra?.currentBalance;
    this.waitSeconds = extra?.waitSeconds;
    this.targetName = extra?.targetName;
  }
}

export function getLevelBadgeEmoji(level: number): string {
  if (level >= 20) return '🟡';
  if (level >= 15) return '🔴';
  if (level >= 10) return '🟣';
  if (level >= 6) return '🔵';
  if (level >= 3) return '🟤';
  return '⚪';
}

export function parseCombatMetadata(raw: string | null | undefined): CombatStateMetadata {
  if (!raw) {
    return { deaths: 0, isDead: false, deadUntilMs: null, lastKillAtMs: null, lastKillerId: null };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<CombatStateMetadata>;
    return {
      deaths: Number.isFinite(Number(parsed.deaths)) ? Math.max(0, Math.floor(Number(parsed.deaths))) : 0,
      isDead: Boolean(parsed.isDead),
      deadUntilMs:
        typeof parsed.deadUntilMs === 'number' && Number.isFinite(parsed.deadUntilMs)
          ? parsed.deadUntilMs
          : null,
      lastKillAtMs:
        typeof parsed.lastKillAtMs === 'number' && Number.isFinite(parsed.lastKillAtMs)
          ? parsed.lastKillAtMs
          : null,
      lastKillerId: typeof parsed.lastKillerId === 'string' ? parsed.lastKillerId : null,
    };
  } catch {
    return { deaths: 0, isDead: false, deadUntilMs: null, lastKillAtMs: null, lastKillerId: null };
  }
}

function serializeCombatMetadata(meta: CombatStateMetadata): string {
  return JSON.stringify(meta);
}

function formatDurationShort(totalSeconds: number): string {
  const s = Math.max(1, Math.ceil(totalSeconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

function getEffectiveAliveState(meta: CombatStateMetadata, nowMs: number): {
  isDead: boolean;
  remainingSeconds: number;
  expired: boolean;
} {
  if (!meta.isDead) {
    return { isDead: false, remainingSeconds: 0, expired: false };
  }
  if (meta.deadUntilMs === null) {
    return { isDead: true, remainingSeconds: 0, expired: false };
  }
  if (nowMs >= meta.deadUntilMs) {
    return { isDead: false, remainingSeconds: 0, expired: true };
  }
  return {
    isDead: true,
    remainingSeconds: Math.max(1, Math.ceil((meta.deadUntilMs - nowMs) / 1000)),
    expired: false,
  };
}

function getShieldExpiryMs(profile: typeof tgUserProfiles.$inferSelect): number {
  const inv = Array.isArray(profile.inventoryJson) ? profile.inventoryJson : [];
  const item = inv.find((i) => i.itemKey === 'shield_24h');
  return item && typeof item.price === 'number' ? item.price : 0;
}

function hasActiveBuff(profile: typeof tgUserProfiles.$inferSelect, nowMs: number): boolean {
  const inv = Array.isArray(profile.inventoryJson) ? profile.inventoryJson : [];
  const item = inv.find((i) => i.itemKey === 'buff_1h');
  return Boolean(item && typeof item.price === 'number' && item.price > nowMs);
}

/**
 * Reads combat stats from tg_group_social ('combat_profile') and normalizes expired death timers cleanly.
 */
export async function getCombatProfile(
  telegramUserId: string,
  nowMs = Date.now()
): Promise<CombatProfileSnapshot> {
  const [row] = await db
    .select()
    .from(tgGroupSocial)
    .where(
      and(
        eq(tgGroupSocial.recordType, COMBAT_SOCIAL_RECORD_TYPE),
        eq(tgGroupSocial.chatId, COMBAT_SOCIAL_CHAT_ID),
        eq(tgGroupSocial.userAId, telegramUserId),
        eq(tgGroupSocial.userBId, COMBAT_SOCIAL_USER_B_ID)
      )
    )
    .limit(1);

  if (!row) {
    return {
      kills: 0,
      deaths: 0,
      isDead: false,
      deadUntilMs: null,
      lastKillAtMs: null,
      lastKillerId: null,
    };
  }

  const meta = parseCombatMetadata(row.userBName);
  const aliveCheck = getEffectiveAliveState(meta, nowMs);
  if (aliveCheck.expired) {
    const healed: CombatStateMetadata = { ...meta, isDead: false, deadUntilMs: null };
    await db
      .update(tgGroupSocial)
      .set({ userBName: serializeCombatMetadata(healed), updatedAt: new Date(nowMs) })
      .where(eq(tgGroupSocial.id, row.id))
      .catch(() => {});
    return {
      kills: Math.max(0, row.score),
      deaths: healed.deaths,
      isDead: false,
      deadUntilMs: null,
      lastKillAtMs: healed.lastKillAtMs,
      lastKillerId: healed.lastKillerId,
    };
  }

  return {
    kills: Math.max(0, row.score),
    deaths: meta.deaths,
    isDead: aliveCheck.isDead,
    deadUntilMs: meta.deadUntilMs,
    lastKillAtMs: meta.lastKillAtMs,
    lastKillerId: meta.lastKillerId,
  };
}

/**
 * Computes real global user rank (across tg_user_profiles + group_user_stats) and kill rank.
 */
export async function computeUserRanks(
  profile: typeof tgUserProfiles.$inferSelect,
  kills: number
): Promise<{ globalRank: number; killRank: number }> {
  const [scoreRow] = await db
    .select({
      groupPts: sql<number>`coalesce(sum(${groupUserStats.rankingPoints} + ${groupUserStats.gamePoints}), 0)::int`,
    })
    .from(groupUserStats)
    .where(eq(groupUserStats.telegramUserId, profile.telegramUserId));

  const myTotalScore = Math.max(0, profile.xp) + Math.max(0, scoreRow?.groupPts ?? 0);

  const [rankRes, killRankRes] = await Promise.all([
    db.execute<{ rank: number }>(sql`
      SELECT count(*)::int + 1 AS rank
      FROM tg_user_profiles u
      LEFT JOIN (
        SELECT telegram_user_id, coalesce(sum(ranking_points + game_points), 0)::int AS g_pts
        FROM group_user_stats
        GROUP BY telegram_user_id
      ) gs ON gs.telegram_user_id = u.telegram_user_id
      WHERE (u.xp + coalesce(gs.g_pts, 0)) > ${myTotalScore}
         OR ((u.xp + coalesce(gs.g_pts, 0)) = ${myTotalScore} AND u.coins > ${profile.coins})
         OR ((u.xp + coalesce(gs.g_pts, 0)) = ${myTotalScore} AND u.coins = ${profile.coins} AND u.id < ${profile.id})
    `),
    db.execute<{ kill_rank: number }>(sql`
      SELECT count(*)::int + 1 AS kill_rank
      FROM tg_user_profiles u
      LEFT JOIN tg_group_social c
        ON c.record_type = ${COMBAT_SOCIAL_RECORD_TYPE}
       AND c.chat_id = ${COMBAT_SOCIAL_CHAT_ID}
       AND c.user_a_id = u.telegram_user_id
       AND c.user_b_id = ${COMBAT_SOCIAL_USER_B_ID}
      WHERE coalesce(c.score, 0) > ${kills}
         OR (coalesce(c.score, 0) = ${kills} AND u.xp > ${profile.xp})
         OR (coalesce(c.score, 0) = ${kills} AND u.xp = ${profile.xp} AND u.id < ${profile.id})
    `),
  ]);

  return {
    globalRank: Math.max(1, Number(rankRes.rows?.[0]?.rank ?? 1)),
    killRank: Math.max(1, Number(killRankRes.rows?.[0]?.kill_rank ?? 1)),
  };
}

function getRealDisplayFirstName(user: {
  first_name?: string | null;
  firstName?: string | null;
  username?: string | null;
  id?: number | string;
}): string {
  const fn = (user.first_name ?? user.firstName ?? '').trim();
  if (fn && fn !== 'Player') return fn;
  if (fn) return fn;
  if (user.username) return `@${user.username}`;
  return `User ${user.id ?? ''}`.trim();
}

function extractTextMentionUser(message: TelegramMessage): TelegramMessage['from'] | null {
  const entities = (message as TelegramMessage & {
    entities?: Array<{ type: string; user?: TelegramMessage['from'] }>;
  }).entities;
  if (!Array.isArray(entities)) return null;
  for (const ent of entities) {
    if (ent.type === 'text_mention' && ent.user && ent.user.id) {
      return ent.user;
    }
  }
  return null;
}

/**
 * Resolves a real Telegram target user from:
 * 1) explicit @username or numeric user ID token
 * 2) Telegram text_mention entity
 * 3) reply_to_message.from
 */
export async function resolveRealTelegramTarget(params: {
  senderId: string;
  chatId: string;
  message: TelegramMessage;
  targetToken?: string;
  usageMessage: string;
}): Promise<ResolvedTelegramTarget | ResolveTargetFailure> {
  const token = (params.targetToken || '').trim();
  const cleanToken = token.replace(/^@/, '').trim();

  // 1. Explicit @username or numeric user ID argument
  if (cleanToken) {
    const cleanLower = cleanToken.toLowerCase();

    // Check text_mention entity first if Telegram attached the full user object
    const mentionedUser = extractTextMentionUser(params.message);
    if (mentionedUser && (mentionedUser.first_name === cleanToken || String(mentionedUser.id) === cleanToken)) {
      if (mentionedUser.is_bot) {
        return { ok: false, reason: 'bot_target', errorMessage: '❌ You cannot target a bot.' };
      }
      if (String(mentionedUser.id) === params.senderId) {
        return { ok: false, reason: 'self_target', errorMessage: '❌ You cannot target yourself.' };
      }
      const prof = await ensureTgUserProfile(mentionedUser);
      return {
        ok: true,
        telegramUserId: prof.telegramUserId,
        firstName: getRealDisplayFirstName({ firstName: prof.firstName, username: prof.username, id: prof.telegramUserId }),
        lastName: prof.lastName,
        username: prof.username,
        profile: prof,
      };
    }

    // Look up in tg_user_profiles
    const [profMatch] = await db
      .select()
      .from(tgUserProfiles)
      .where(
        or(
          eq(tgUserProfiles.telegramUserId, cleanToken),
          sql`lower(${tgUserProfiles.username}) = ${cleanLower}`
        )
      )
      .limit(1);

    if (profMatch) {
      // Also check if known bot in group_members
      const [gmBotCheck] = await db
        .select({ isBot: groupMembers.isBot })
        .from(groupMembers)
        .where(eq(groupMembers.telegramUserId, profMatch.telegramUserId))
        .limit(1);
      if (gmBotCheck?.isBot) {
        return { ok: false, reason: 'bot_target', errorMessage: '❌ You cannot target a bot.' };
      }
      if (profMatch.telegramUserId === params.senderId) {
        return { ok: false, reason: 'self_target', errorMessage: '❌ You cannot target yourself.' };
      }
      return {
        ok: true,
        telegramUserId: profMatch.telegramUserId,
        firstName: getRealDisplayFirstName({ firstName: profMatch.firstName, username: profMatch.username, id: profMatch.telegramUserId }),
        lastName: profMatch.lastName,
        username: profMatch.username,
        profile: profMatch,
      };
    }

    // Look up in group_members (prefer current chat)
    const gmMatches = await db
      .select()
      .from(groupMembers)
      .where(
        or(
          eq(groupMembers.telegramUserId, cleanToken),
          sql`lower(${groupMembers.username}) = ${cleanLower}`
        )
      )
      .orderBy(desc(groupMembers.lastSeenAt))
      .limit(5);
    const gm = gmMatches.find((m) => m.telegramChatId === params.chatId) || gmMatches[0];
    if (gm) {
      if (gm.isBot) {
        return { ok: false, reason: 'bot_target', errorMessage: '❌ You cannot target a bot.' };
      }
      if (gm.telegramUserId === params.senderId) {
        return { ok: false, reason: 'self_target', errorMessage: '❌ You cannot target yourself.' };
      }
      const prof = await ensureTgUserProfile({
        id: gm.telegramUserId,
        first_name: gm.firstName,
        last_name: gm.lastName ?? undefined,
        username: gm.username ?? undefined,
      });
      return {
        ok: true,
        telegramUserId: prof.telegramUserId,
        firstName: getRealDisplayFirstName({ firstName: prof.firstName, username: prof.username, id: prof.telegramUserId }),
        lastName: prof.lastName,
        username: prof.username,
        profile: prof,
      };
    }

    // Look up in telegram_users
    const [tgUser] = await db
      .select()
      .from(telegramUsers)
      .where(
        or(
          eq(telegramUsers.telegramUserId, cleanToken),
          sql`lower(${telegramUsers.username}) = ${cleanLower}`
        )
      )
      .limit(1);
    if (tgUser) {
      if (tgUser.telegramUserId === params.senderId) {
        return { ok: false, reason: 'self_target', errorMessage: '❌ You cannot target yourself.' };
      }
      const prof = await ensureTgUserProfile({
        id: tgUser.telegramUserId,
        first_name: tgUser.firstName || tgUser.username || 'Member',
        last_name: tgUser.lastName ?? undefined,
        username: tgUser.username ?? undefined,
      });
      return {
        ok: true,
        telegramUserId: prof.telegramUserId,
        firstName: getRealDisplayFirstName({ firstName: prof.firstName, username: prof.username, id: prof.telegramUserId }),
        lastName: prof.lastName,
        username: prof.username,
        profile: prof,
      };
    }

    // Look up in group_user_stats
    const [gus] = await db
      .select()
      .from(groupUserStats)
      .where(
        or(
          eq(groupUserStats.telegramUserId, cleanToken),
          sql`lower(${groupUserStats.username}) = ${cleanLower}`
        )
      )
      .limit(1);
    if (gus) {
      if (gus.telegramUserId === params.senderId) {
        return { ok: false, reason: 'self_target', errorMessage: '❌ You cannot target yourself.' };
      }
      const prof = await ensureTgUserProfile({
        id: gus.telegramUserId,
        first_name: gus.firstName,
        last_name: gus.lastName ?? undefined,
        username: gus.username ?? undefined,
      });
      return {
        ok: true,
        telegramUserId: prof.telegramUserId,
        firstName: getRealDisplayFirstName({ firstName: prof.firstName, username: prof.username, id: prof.telegramUserId }),
        lastName: prof.lastName,
        username: prof.username,
        profile: prof,
      };
    }

    return {
      ok: false,
      reason: 'not_found',
      errorMessage: `❌ User @${cleanToken} was not found. Ask them to send a message or reply directly to their message.`,
    };
  }

  // 2. Fallback: reply_to_message.from or text_mention entity without explicit token
  const replyUser = params.message.reply_to_message?.from || extractTextMentionUser(params.message);
  if (!replyUser) {
    return {
      ok: false,
      reason: 'missing_target',
      errorMessage: params.usageMessage,
    };
  }
  if (replyUser.is_bot) {
    return { ok: false, reason: 'bot_target', errorMessage: '❌ You cannot target a bot.' };
  }
  if (String(replyUser.id) === params.senderId) {
    return { ok: false, reason: 'self_target', errorMessage: '❌ You cannot target yourself.' };
  }

  const prof = await ensureTgUserProfile(replyUser);
  return {
    ok: true,
    telegramUserId: prof.telegramUserId,
    firstName: getRealDisplayFirstName(replyUser),
    lastName: prof.lastName,
    username: prof.username,
    profile: prof,
  };
}

function parsePositiveIntegerAmount(token?: string): number | null {
  if (!token) return null;
  const cleaned = token.trim().replace(/^\$/, '');
  if (!/^\d+$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > COMBAT_GAME_CONFIG.maxGiveAmount) {
    return null;
  }
  return parsed;
}

export async function handleEconomyCombatCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: TelegramMessage;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const cmd = params.command.toLowerCase();
  if (!ECONOMY_COMBAT_COMMAND_NAMES.has(cmd)) {
    return { handled: false, reason: 'not_economy_combat_command', command: cmd };
  }

  const from = params.message.from;
  if (!from) {
    return { handled: false, reason: 'missing_sender', command: cmd };
  }

  const chatId = String(params.message.chat.id);
  const replyToId =
    params.message.chat.type === 'group' || params.message.chat.type === 'supergroup'
      ? params.message.message_id
      : undefined;
  const senderId = String(from.id);

  const sendPlain = async (text: string, reason: string) => {
    const sent = await sendTelegramMessage({
      chatId,
      text,
      replyToMessageId: replyToId,
      disableWebPagePreview: true,
    });
    if (!sent.ok) {
      const permanentTelegramError =
        Boolean(sent.chatInaccessible) || sent.errorCode === 403 || sent.errorCode === 400;
      return {
        handled: permanentTelegramError,
        failed: !permanentTelegramError,
        reason: sent.chatInaccessible
          ? 'chat_inaccessible'
          : `telegram_send_failed:${sent.errorCode ?? 'unknown'}`,
        command: cmd,
      };
    }
    return {
      handled: true,
      failed: false,
      reason,
      command: cmd,
      replyMessageId: sent.messageId,
    };
  };

  try {
    const senderProfile = await ensureTgUserProfile(from);

    // =========================================================================
    // 1. BALANCE COMMAND (/balance, /bal)
    // =========================================================================
    if (cmd === 'balance' || cmd === 'bal') {
      let displayProfile = senderProfile;
      let displayFirstName = getRealDisplayFirstName(from);

      const hasExplicitArg = params.args.length > 0 && params.args[0].trim().length > 0;
      const hasReplyUser = Boolean(params.message.reply_to_message?.from && !params.message.reply_to_message.from.is_bot);

      if (hasExplicitArg) {
        const resolved = await resolveRealTelegramTarget({
          senderId,
          chatId,
          message: params.message,
          targetToken: params.args[0],
          usageMessage: `Usage: /${cmd} or /${cmd} @username`,
        });
        if (!resolved.ok) {
          if (resolved.reason === 'self_target') {
            displayProfile = senderProfile;
            displayFirstName = getRealDisplayFirstName(from);
          } else {
            return await sendPlain(resolved.errorMessage, `balance_target_${resolved.reason}`);
          }
        } else {
          displayProfile = resolved.profile;
          displayFirstName = resolved.firstName;
        }
      } else if (hasReplyUser && params.message.reply_to_message?.from) {
        const rUser = params.message.reply_to_message.from;
        displayProfile = await ensureTgUserProfile(rUser);
        displayFirstName = getRealDisplayFirstName(rUser);
      }

      const [combat, ranks] = await Promise.all([
        getCombatProfile(displayProfile.telegramUserId),
        Promise.resolve({ globalRank: 1, killRank: 1 }),
      ]);
      const computedRanks = await computeUserRanks(displayProfile, combat.kills);
      void ranks;

      const lv = calcLevelFromXp(displayProfile.xp);
      const levelDot = getLevelBadgeEmoji(lv.level);
      const statusText = combat.isDead ? 'dead' : 'alive';

      const balanceText = [
        `💓 ${displayFirstName}`,
        `💰 Coins: $${displayProfile.coins}`,
        `🏆 Rank: ${computedRanks.globalRank}`,
        `🛡️ Status: ${statusText}`,
        `⚔️ Kills: ${combat.kills} (#${computedRanks.killRank})`,
        `${levelDot} Level ${lv.level}: ${lv.currentXp}/${lv.nextLevelXp}`,
      ].join('\n');

      return await sendPlain(balanceText, 'balance_shown');
    }

    // =========================================================================
    // 2. KILL COMMAND (/kill @username or reply)
    // =========================================================================
    if (cmd === 'kill') {
      const targetToken = params.args[0];
      const resolved = await resolveRealTelegramTarget({
        senderId,
        chatId,
        message: params.message,
        targetToken,
        usageMessage: '⚠️ Usage: /kill @username (or reply to a member\'s message with /kill).',
      });
      if (!resolved.ok) {
        return await sendPlain(resolved.errorMessage, `kill_${resolved.reason}`);
      }

      const nowMs = Date.now();
      const targetName = resolved.firstName;
      const killerName = getRealDisplayFirstName(from);

      // Check active shield from /protect
      const shieldExp = getShieldExpiryMs(resolved.profile);
      if (shieldExp > nowMs) {
        const remSecs = Math.ceil((shieldExp - nowMs) / 1000);
        return await sendPlain(
          `🛡️ ${targetName} is protected by an active Shield (${formatDurationShort(remSecs)} left).`,
          'kill_target_shielded'
        );
      }

      // Calculate reward & XP using existing game configuration
      const baseCoins =
        crypto.randomInt(COMBAT_GAME_CONFIG.killMinCoins, COMBAT_GAME_CONFIG.killMaxCoins + 1) +
        Math.min(COMBAT_GAME_CONFIG.killMaxLevelBonusCoins, Math.max(0, resolved.profile.level - 1) * 20);
      const baseXp = crypto.randomInt(COMBAT_GAME_CONFIG.killMinXp, COMBAT_GAME_CONFIG.killMaxXp + 1);
      const buffActive = hasActiveBuff(senderProfile, nowMs);
      const earnedCoins = buffActive ? Math.round(baseCoins * 1.5) : baseCoins;
      const earnedXp = buffActive ? Math.round(baseXp * 1.5) : baseXp;

      const txKey =
        params.updateId !== 0
          ? `kill:${params.updateId}:${senderId}`
          : `kill:0:${senderId}:${resolved.telegramUserId}:${nowMs}:${crypto.randomBytes(4).toString('hex')}`;

      const txOutcome = await db.transaction(async (tx) => {
        // 1. Idempotency check in ledger
        const insertedTx = await tx
          .insert(tgEconomyTransactions)
          .values({
            txKey,
            fromTelegramId: resolved.telegramUserId,
            toTelegramId: senderId,
            amount: earnedCoins,
            txType: 'kill_reward',
            description: `${killerName} killed ${targetName} (+$${earnedCoins}, +${earnedXp} XP)`,
          })
          .onConflictDoNothing({ target: tgEconomyTransactions.txKey })
          .returning({ id: tgEconomyTransactions.id });

        if (insertedTx.length === 0) {
          throw new TransactionAbortError('duplicate_kill', '⚠️ Duplicate kill request blocked.');
        }

        // 2. Ensure combat profile rows exist for both killer and target (locked via UPDATE/SELECT in tx)
        const defaultMetaJson = serializeCombatMetadata({
          deaths: 0,
          isDead: false,
          deadUntilMs: null,
          lastKillAtMs: null,
          lastKillerId: null,
        });

        await tx
          .insert(tgGroupSocial)
          .values([
            {
              recordType: COMBAT_SOCIAL_RECORD_TYPE,
              chatId: COMBAT_SOCIAL_CHAT_ID,
              userAId: senderId,
              userAName: killerName.slice(0, 120),
              userBId: COMBAT_SOCIAL_USER_B_ID,
              userBName: defaultMetaJson,
              score: 0,
            },
            {
              recordType: COMBAT_SOCIAL_RECORD_TYPE,
              chatId: COMBAT_SOCIAL_CHAT_ID,
              userAId: resolved.telegramUserId,
              userAName: targetName.slice(0, 120),
              userBId: COMBAT_SOCIAL_USER_B_ID,
              userBName: defaultMetaJson,
              score: 0,
            },
          ])
          .onConflictDoNothing({
            target: [
              tgGroupSocial.recordType,
              tgGroupSocial.chatId,
              tgGroupSocial.userAId,
              tgGroupSocial.userBId,
            ],
          });

        const [killerCombatRow] = await tx
          .select()
          .from(tgGroupSocial)
          .where(
            and(
              eq(tgGroupSocial.recordType, COMBAT_SOCIAL_RECORD_TYPE),
              eq(tgGroupSocial.chatId, COMBAT_SOCIAL_CHAT_ID),
              eq(tgGroupSocial.userAId, senderId),
              eq(tgGroupSocial.userBId, COMBAT_SOCIAL_USER_B_ID)
            )
          )
          .for('update')
          .limit(1);

        const [targetCombatRow] = await tx
          .select()
          .from(tgGroupSocial)
          .where(
            and(
              eq(tgGroupSocial.recordType, COMBAT_SOCIAL_RECORD_TYPE),
              eq(tgGroupSocial.chatId, COMBAT_SOCIAL_CHAT_ID),
              eq(tgGroupSocial.userAId, resolved.telegramUserId),
              eq(tgGroupSocial.userBId, COMBAT_SOCIAL_USER_B_ID)
            )
          )
          .for('update')
          .limit(1);

        const killerMeta = parseCombatMetadata(killerCombatRow?.userBName);
        const killerAlive = getEffectiveAliveState(killerMeta, nowMs);
        if (killerAlive.isDead) {
          throw new TransactionAbortError(
            'killer_dead',
            `💀 You are currently dead! Respawn in ${formatDurationShort(killerAlive.remainingSeconds)} before using /kill.`,
            { waitSeconds: killerAlive.remainingSeconds }
          );
        }

        if (killerMeta.lastKillAtMs) {
          const elapsedMs = nowMs - killerMeta.lastKillAtMs;
          const cooldownMs = COMBAT_GAME_CONFIG.killCooldownSeconds * 1000;
          if (elapsedMs < cooldownMs) {
            const remSec = Math.ceil((cooldownMs - elapsedMs) / 1000);
            throw new TransactionAbortError(
              'kill_cooldown',
              `⏳ Kill cooldown active! Wait ${remSec}s before attacking again.`,
              { waitSeconds: remSec }
            );
          }
        }

        const targetMeta = parseCombatMetadata(targetCombatRow?.userBName);
        const targetAlive = getEffectiveAliveState(targetMeta, nowMs);
        if (targetAlive.isDead) {
          const waitText =
            targetAlive.remainingSeconds > 0
              ? ` Wait ${formatDurationShort(targetAlive.remainingSeconds)} before targeting them again.`
              : '';
          throw new TransactionAbortError(
            'target_already_dead',
            `💀 ${targetName} is already dead!${waitText}`,
            { waitSeconds: targetAlive.remainingSeconds, targetName }
          );
        }

        // 3. Read current killer wallet/XP and update transactionally
        const [killerWallet] = await tx
          .select()
          .from(tgUserProfiles)
          .where(eq(tgUserProfiles.telegramUserId, senderId))
          .for('update')
          .limit(1);

        const nextCoins = Math.max(0, (killerWallet?.coins ?? 0) + earnedCoins);
        const nextXp = Math.max(0, (killerWallet?.xp ?? 0) + earnedXp);
        const nextLv = calcLevelFromXp(nextXp).level;
        const nextBadges = Array.isArray(killerWallet?.badgesJson)
          ? [...killerWallet.badgesJson]
          : ['✨ Member'];
        if (nextLv >= 5 && !nextBadges.includes('🔥 Rising Star')) nextBadges.push('🔥 Rising Star');
        if (nextLv >= 10 && !nextBadges.includes('👑 Gold Legend')) nextBadges.push('👑 Gold Legend');
        if (nextCoins >= 5000 && !nextBadges.includes('💎 Wealth Tycoon')) nextBadges.push('💎 Wealth Tycoon');

        await tx
          .update(tgUserProfiles)
          .set({
            coins: nextCoins,
            xp: nextXp,
            level: nextLv,
            badgesJson: nextBadges,
            updatedAt: new Date(nowMs),
          })
          .where(eq(tgUserProfiles.telegramUserId, senderId));

        // 4. Update killer kills + cooldown + ensure alive
        const nextKillerMeta: CombatStateMetadata = {
          deaths: killerMeta.deaths,
          isDead: false,
          deadUntilMs: null,
          lastKillAtMs: nowMs,
          lastKillerId: killerMeta.lastKillerId,
        };
        await tx
          .update(tgGroupSocial)
          .set({
            userAName: killerName.slice(0, 120),
            score: Math.max(0, killerCombatRow?.score ?? 0) + 1,
            userBName: serializeCombatMetadata(nextKillerMeta),
            updatedAt: new Date(nowMs),
          })
          .where(eq(tgGroupSocial.id, killerCombatRow!.id));

        // 5. Update target status -> dead & increment deaths
        const nextTargetMeta: CombatStateMetadata = {
          deaths: targetMeta.deaths + 1,
          isDead: true,
          deadUntilMs: nowMs + COMBAT_GAME_CONFIG.killRespawnSeconds * 1000,
          lastKillAtMs: targetMeta.lastKillAtMs,
          lastKillerId: senderId,
        };
        await tx
          .update(tgGroupSocial)
          .set({
            userAName: targetName.slice(0, 120),
            userBName: serializeCombatMetadata(nextTargetMeta),
            updatedAt: new Date(nowMs),
          })
          .where(eq(tgGroupSocial.id, targetCombatRow!.id));

        return { ok: true as const };
      });

      void txOutcome;
      return await sendPlain(
        `💓 ${killerName} killed ${targetName}!\n💰 Earned: $${earnedCoins}, +${earnedXp} XP`,
        'kill_success'
      );
    }

    // =========================================================================
    // 3. GIVE COMMAND (/give @username amount | /give amount @username | reply /give amount)
    // =========================================================================
    if (cmd === 'give') {
      const usageMsg =
        '⚠️ Usage: /give @username <amount> (or reply to a user\'s message with /give <amount>).';

      let targetToken: string | undefined;
      let amountToken: string | undefined;

      const replyUser = params.message.reply_to_message?.from;
      if (params.args.length === 0) {
        return await sendPlain(usageMsg, 'give_usage');
      }

      if (params.args.length === 1) {
        if (!replyUser) {
          return await sendPlain(usageMsg, 'give_usage');
        }
        amountToken = params.args[0];
      } else {
        const firstIsAmt = parsePositiveIntegerAmount(params.args[0]) !== null;
        const secondIsAmt = parsePositiveIntegerAmount(params.args[1]) !== null;
        if (!firstIsAmt && secondIsAmt) {
          targetToken = params.args[0];
          amountToken = params.args[1];
        } else if (firstIsAmt && !secondIsAmt) {
          amountToken = params.args[0];
          targetToken = params.args[1];
        } else {
          // Default order: /give @target amount
          targetToken = params.args[0];
          amountToken = params.args[1];
        }
      }

      const amount = parsePositiveIntegerAmount(amountToken);
      if (amount === null) {
        return await sendPlain(
          '⚠️ Please provide a valid positive whole coin amount (e.g. /give @username 500).',
          'give_invalid_amount'
        );
      }

      const resolved = await resolveRealTelegramTarget({
        senderId,
        chatId,
        message: params.message,
        targetToken,
        usageMessage: usageMsg,
      });
      if (!resolved.ok) {
        return await sendPlain(resolved.errorMessage, `give_${resolved.reason}`);
      }

      const recipientName = resolved.firstName;
      const senderName = getRealDisplayFirstName(from);
      const xpGained = COMBAT_GAME_CONFIG.giveXpReward;
      const nowMs = Date.now();
      const txKey =
        params.updateId !== 0
          ? `give:${params.updateId}:${senderId}:${resolved.telegramUserId}`
          : `give:0:${senderId}:${resolved.telegramUserId}:${nowMs}:${crypto.randomBytes(4).toString('hex')}`;

      await db.transaction(async (tx) => {
        // 1. Check idempotency key first (rolled back automatically if transfer aborts)
        const dup = await tx
          .insert(tgEconomyTransactions)
          .values({
            txKey,
            fromTelegramId: senderId,
            toTelegramId: resolved.telegramUserId,
            amount,
            txType: 'give',
            description: `${senderName} gave $${amount} to ${recipientName}`,
          })
          .onConflictDoNothing({ target: tgEconomyTransactions.txKey })
          .returning({ id: tgEconomyTransactions.id });

        if (dup.length === 0) {
          throw new TransactionAbortError('duplicate_transfer', '⚠️ Duplicate transfer blocked.');
        }

        // 2. Atomic conditional debit: coins >= amount guarantees zero negative balances
        const [debitedSender] = await tx
          .update(tgUserProfiles)
          .set({
            coins: sql`${tgUserProfiles.coins} - ${amount}`,
            updatedAt: new Date(nowMs),
          })
          .where(
            and(
              eq(tgUserProfiles.telegramUserId, senderId),
              sql`${tgUserProfiles.coins} >= ${amount}`
            )
          )
          .returning({
            coins: tgUserProfiles.coins,
            xp: tgUserProfiles.xp,
            badgesJson: tgUserProfiles.badgesJson,
          });

        if (!debitedSender) {
          const [curSender] = await tx
            .select({ coins: tgUserProfiles.coins })
            .from(tgUserProfiles)
            .where(eq(tgUserProfiles.telegramUserId, senderId))
            .limit(1);
          const available = curSender?.coins ?? 0;
          throw new TransactionAbortError(
            'insufficient_balance',
            `❌ Insufficient coins! You tried to give $${amount}, but your balance is $${available}.`,
            { currentBalance: available }
          );
        }

        // 3. Credit recipient atomically
        const [creditedRecipient] = await tx
          .update(tgUserProfiles)
          .set({
            coins: sql`${tgUserProfiles.coins} + ${amount}`,
            updatedAt: new Date(nowMs),
          })
          .where(eq(tgUserProfiles.telegramUserId, resolved.telegramUserId))
          .returning({ coins: tgUserProfiles.coins });

        if (!creditedRecipient) {
          throw new TransactionAbortError(
            'recipient_update_failed',
            '❌ Recipient account could not be credited.'
          );
        }

        // 4. Award XP to sender and sync level transactionally
        const nextXp = Math.max(0, debitedSender.xp + xpGained);
        const nextLv = calcLevelFromXp(nextXp).level;
        const nextBadges = Array.isArray(debitedSender.badgesJson)
          ? [...debitedSender.badgesJson]
          : ['✨ Member'];
        if (nextLv >= 5 && !nextBadges.includes('🔥 Rising Star')) nextBadges.push('🔥 Rising Star');
        if (nextLv >= 10 && !nextBadges.includes('👑 Gold Legend')) nextBadges.push('👑 Gold Legend');

        await tx
          .update(tgUserProfiles)
          .set({
            xp: nextXp,
            level: nextLv,
            badgesJson: nextBadges,
            updatedAt: new Date(nowMs),
          })
          .where(eq(tgUserProfiles.telegramUserId, senderId));
      });

      return await sendPlain(
        `💓 ${recipientName} received $${amount}\n⚡️ XP gained: +${xpGained}`,
        'give_success'
      );
    }

    return { handled: false, reason: 'unhandled_economy_combat_command', command: cmd };
  } catch (err) {
    if (err instanceof TransactionAbortError) {
      return await sendPlain(err.message, `${cmd}_${err.code}`);
    }
    console.error(`[Economy Combat] Command /${cmd} failed:`, err);
    await sendTelegramMessage({
      chatId,
      replyToMessageId: replyToId,
      text: `❌ Could not complete /${cmd} due to a database error. No changes were saved.`,
    }).catch(() => {});
    return {
      handled: true,
      failed: true,
      reason: `economy_combat_db_error:${cmd}`,
      command: cmd,
    };
  }
}
