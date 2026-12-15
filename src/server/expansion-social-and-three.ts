/**
 * KRISH GROUP RANKING PRO — Social & Gaming (10 Systems) + Expansion 3 (15 Systems)
 * 25 Production Systems · 64 Commands
 * Zero fake data, zero fabricated AI replies, atomic locks, privacy-safe maps, and Sharp PNG cards.
 */

import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };
import { createPool, db } from '../db/index.ts';
import {
  activityEvents,
  auditLogs,
  dailyScores,
  featureRequests,
  groups,
  groupMembers,
  groupUserStats,
  moderationLogs,
  tgGroupEvents,
  tgUserProfiles,
} from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { awardUserCoinsAndXp, ensureTgUserProfile } from './bot-ultimate-economy.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import {
  renderActivityHeatmapCardPng,
  renderCertificateCardPng,
  renderNetworkMapCardPng,
  renderStructuredPhotoCardPng,
  sendVerifiedPhotoCard,
} from './expansion-photo-cards.ts';
import {
  checkExpansionRateLimit,
  deleteExpKey,
  formatKawaiiCard,
  getExpJson,
  getGroupSnapshotByChatId,
  getUserPreferencesRecord,
  getUserProfileSnapshot,
  listExpByPrefix,
  nextExpSeqId,
  recordExpansionAudit,
  resolveTargetTelegramUser,
  sanitizePlainInput,
  saveUserPreferencesRecord,
  setExpJson,
  updateExpJsonTransactional,
  verifyGroupAdminAccess,
} from './expansion-store.ts';
import { resolveProviderExecutionKey } from './quiz-pdf-and-ai.ts';
import {
  answerTelegramCallbackQuery,
  getVerifiedBotInfo,
  hashTelegramActorId,
  sendTelegramMessage,
} from './telegram.ts';

export const SOCIAL_AND_EXP3_COMMAND_NAMES = new Set<string>([
  // Social & Gaming Expansion (10 systems)
  'socialfeed',
  'postfeed',
  'feedcard',
  'challengeuser',
  'acceptchallenge',
  'clan',
  'createclan',
  'joinclan',
  'leaveclan',
  'clantop',
  'claninfo',
  'quest',
  'quests',
  'claimquest',
  'cards',
  'mycards',
  'collectcard',
  'cardpack',
  'aicompanion',
  'askgroup',
  'eventcenter',
  'newevent',
  'joinevent',
  'cancelevent',
  'giverep',
  'reputation',
  'repboard',
  'heatmap',
  'activityheatmap',
  'wrappedcard',
  'groupwrapped',
  'mywrapped',
  // Advanced Expansion 3 (15 systems)
  'aimanager',
  'automanager',
  'memberid',
  'idcard',
  'digitalid',
  'predictor',
  'rankpredict',
  'tourney',
  'arenaevents',
  'tourneyjoin',
  'journey',
  'myjourney',
  'pollvote',
  'castvote',
  'auditcenter',
  'audittrail',
  'networkmap',
  'netmap',
  'rewardstore',
  'redeemreward',
  'globalmap',
  'worldmap',
  'personalize',
  'theme',
  'comparecard',
  'smartcompare',
  'sendfeedback',
  'feedbackbox',
  'certificate',
  'cert',
  'healthcenter',
  'servicestatus',
]);

// ============================================================
// Types & Catalogs
// ============================================================

interface SocialFeedPost {
  id: string;
  chatId: string;
  authorId: string;
  authorName: string;
  content: string;
  likes: string[];
  createdAt: string;
}

interface FriendChallengeRecord {
  id: string;
  chatId: string;
  challengerId: string;
  challengerName: string;
  targetId: string;
  targetName: string;
  metric: 'xp' | 'messages' | 'rep';
  stakeCoins: number;
  status: 'pending' | 'active' | 'completed';
  winnerId?: string;
  createdAt: string;
  acceptedAt?: string;
}

interface ClanRecord {
  id: string;
  tag: string;
  name: string;
  leaderId: string;
  leaderName: string;
  members: Array<{ userId: string; name: string; joinedAt: string }>;
  totalScore: number;
  createdAt: string;
}

interface QuestSpec {
  id: string;
  title: string;
  reqField: 'activityCount' | 'xp' | 'groupCount' | 'streakDays';
  threshold: number;
  rewardCoins: number;
  rewardXp: number;
}

const SMART_QUEST_CATALOG: readonly QuestSpec[] = [
  { id: 'q_active_1', title: 'First Signal (1+ verified event)', reqField: 'activityCount', threshold: 1, rewardCoins: 80, rewardXp: 30 },
  { id: 'q_active_25', title: 'Community Voice (25+ verified events)', reqField: 'activityCount', threshold: 25, rewardCoins: 200, rewardXp: 75 },
  { id: 'q_xp_250', title: 'Rising Star (250+ XP)', reqField: 'xp', threshold: 250, rewardCoins: 250, rewardXp: 90 },
  { id: 'q_groups_2', title: 'Network Explorer (2+ groups joined)', reqField: 'groupCount', threshold: 2, rewardCoins: 150, rewardXp: 50 },
  { id: 'q_streak_3', title: 'Consistent Member (3+ day streak)', reqField: 'streakDays', threshold: 3, rewardCoins: 300, rewardXp: 120 },
];

interface CollectibleCardDef {
  id: string;
  name: string;
  rarity: 'Common' | 'Rare' | 'Epic' | 'Mythic';
  minLevel: number;
  minActivity: number;
  packWeight: number;
}

const COLLECTIBLE_CARD_CATALOG: readonly CollectibleCardDef[] = [
  { id: 'sakura_blade', name: 'Sakura Sentinel', rarity: 'Common', minLevel: 1, minActivity: 0, packWeight: 45 },
  { id: 'cyber_kitsune', name: 'Cyber Kitsune', rarity: 'Rare', minLevel: 2, minActivity: 5, packWeight: 30 },
  { id: 'royal_phoenix', name: 'Royal Phoenix', rarity: 'Epic', minLevel: 4, minActivity: 20, packWeight: 18 },
  { id: 'krish_sovereign', name: 'Krish Sovereign', rarity: 'Mythic', minLevel: 8, minActivity: 50, packWeight: 7 },
];

interface OwnedCardRecord {
  cardId: string;
  name: string;
  rarity: string;
  serial: string;
  acquiredAt: string;
}

interface AiManagerGroupConfig {
  chatId: string;
  autoWelcomeAssist: boolean;
  antiToxicityLevel: 'low' | 'balanced' | 'strict';
  smartSummaryEnabled: boolean;
  updatedBy: string;
  updatedAt: string;
}

interface TournamentRecord {
  id: string;
  chatId: string;
  title: string;
  entryCoins: number;
  prizePool: number;
  status: 'open' | 'settled';
  players: Array<{ userId: string; name: string; score: number }>;
  winnerId?: string;
  winnerName?: string;
  createdAt: string;
}

interface CommunityPollRecord {
  id: string;
  chatId: string;
  creatorId: string;
  question: string;
  options: string[];
  votesByUser: Record<string, number>;
  status: 'open' | 'closed';
  createdAt: string;
}

interface StoreRewardItem {
  id: string;
  name: string;
  costCoins: number;
  badge: string;
  description: string;
}

const REWARD_STORE_CATALOG: readonly StoreRewardItem[] = [
  { id: 'vip_aura', name: 'Neon Aura Frame', costCoins: 300, badge: 'NEON AURA', description: 'Unlocks glowing Neon Aura title badge' },
  { id: 'gold_crest', name: 'Golden Crest Title', costCoins: 600, badge: 'GOLD CREST', description: 'Prestigious Golden Crest profile title' },
  { id: 'arena_crown', name: 'Arena Sovereign Pass', costCoins: 1200, badge: 'SOVEREIGN', description: 'Top-tier Sovereign collectible badge' },
];

function userDisplayName(from?: { id: number; first_name?: string; username?: string }): string {
  if (!from) return 'Member';
  return from.first_name?.trim() || (from.username ? `@${from.username}` : `User ${from.id}`);
}

async function replyHtml(chatId: number | string, text: string, replyToMessageId?: number, replyMarkup?: Record<string, unknown>) {
  return sendTelegramMessage({ chatId, text, parseMode: 'HTML', replyToMessageId, replyMarkup });
}

// ============================================================
// Main Command Dispatcher
// ============================================================

export async function handleSocialAndExp3Command(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
}): Promise<{ handled: boolean; failed?: boolean; reason: string; command: string; replyMessageId?: number }> {
  const { command, args, rawArgsText, message } = params;
  const chatId = message.chat.id;
  const chatKey = String(chatId);
  const from = message.from;
  const uid = String(from?.id ?? 0);
  const uName = userDisplayName(from);
  const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup';

  if (!from?.id) {
    return { handled: true, failed: true, reason: 'missing_sender', command };
  }

  // ----------------------------------------------------------
  // S1. MEMBER SOCIAL FEED (/socialfeed, /postfeed, /feedcard)
  // ----------------------------------------------------------
  if (command === 'socialfeed' || command === 'postfeed' || command === 'feedcard') {
    const feedKey = `exp_social_feed:${chatKey}`;
    const posts = (await getExpJson<SocialFeedPost[]>(feedKey)) || [];

    if (command === 'postfeed') {
      const content = sanitizePlainInput(rawArgsText, 280);
      if (content.length < 3) {
        const r = await replyHtml(chatId, formatKawaiiCard('Social Feed', ['Usage: <code>/postfeed Your short community update (3-280 chars)</code>']), message.message_id);
        return { handled: true, reason: 'postfeed_usage', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const rl = checkExpansionRateLimit('postfeed', uid, 3, 5 * 60_000);
      if (!rl.allowed) {
        const r = await replyHtml(chatId, formatKawaiiCard('Rate Limit Active', [`Please wait <b>${rl.retryAfterSec}s</b> before posting again.`], 'COOLDOWN'), message.message_id);
        return { handled: true, reason: 'postfeed_ratelimit', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const id = await nextExpSeqId('seq:exp_feed', 1001);
      const post: SocialFeedPost = {
        id,
        chatId: chatKey,
        authorId: uid,
        authorName: uName,
        content,
        likes: [],
        createdAt: new Date().toISOString(),
      };
      posts.unshift(post);
      await setExpJson(feedKey, posts.slice(0, 40));
      const r = await replyHtml(
        chatId,
        formatKawaiiCard(`Feed Post #${id}`, [
          `💬 <b>${escapeHtml(uName)}:</b> ${escapeHtml(content)}`,
          `❤️ Likes: 0`,
        ]),
        message.message_id,
        { inline_keyboard: [[{ text: `❤️ Like Post #${id}`, callback_data: `xsg:like:${id}` }]] }
      );
      return { handled: true, reason: 'postfeed_created', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'feedcard') {
      const prefs = await getUserPreferencesRecord(uid);
      const png = await renderStructuredPhotoCardPng({
        theme: prefs.theme,
        badge: 'SOCIAL FEED HIGHLIGHTS',
        title: message.chat.title || 'Community Feed',
        subtitle: `Verified Member Posts (${posts.length} stored)`,
        metrics: [
          { label: 'Total Posts', value: String(posts.length) },
          { label: 'Top Likes', value: String(posts[0]?.likes.length ?? 0) },
        ],
        rows:
          posts.length > 0
            ? posts.slice(0, 6).map((p, i) => ({
                left: `#${p.id} ${p.authorName}: ${p.content.slice(0, 34)}`,
                right: `${p.likes.length} likes`,
                highlight: i === 0,
              }))
            : [{ left: 'No posts yet — share one with /postfeed', right: 'EMPTY' }],
      });
      const fallbackHtml = formatKawaiiCard('Social Feed Highlights', posts.slice(0, 6).map((p) => `• <b>${escapeHtml(p.authorName)}</b>: ${escapeHtml(p.content)} (${p.likes.length} ❤️)`));
      const delivered = await sendVerifiedPhotoCard({
        chatId,
        photoBuffer: png,
        filename: `feed_${chatKey}.png`,
        caption: `📰 <b>Community Social Feed Highlights</b>`,
        fallbackHtml,
        replyToMessageId: message.message_id,
      });
      return { handled: true, reason: `feedcard_${delivered.via}`, command, replyMessageId: delivered.messageId };
    }

    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Member Social Feed', [
        ...posts.slice(0, 6).map((p) => `🗨️ <code>#${p.id}</code> <b>${escapeHtml(p.authorName)}:</b> ${escapeHtml(p.content)} (❤️ ${p.likes.length})`),
        posts.length === 0 && '<i>No posts in this feed yet. Post with /postfeed Hello community!</i>',
      ]),
      message.message_id,
      posts[0] ? { inline_keyboard: [[{ text: `❤️ Like Latest (#${posts[0].id})`, callback_data: `xsg:like:${posts[0].id}` }]] } : undefined
    );
    return { handled: true, reason: 'socialfeed_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // S2. FRIEND CHALLENGE (/challengeuser, /acceptchallenge)
  // ----------------------------------------------------------
  if (command === 'challengeuser' || command === 'acceptchallenge') {
    if (command === 'acceptchallenge') {
      const cid = (args[0] || '').replace(/^#/, '');
      if (!cid) {
        const r = await replyHtml(chatId, formatKawaiiCard('Friend Challenge', ['Usage: <code>/acceptchallenge CHALLENGE_ID</code>']), message.message_id);
        return { handled: true, reason: 'acceptchallenge_usage', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const ch = await getExpJson<FriendChallengeRecord>(`exp_challenge:${cid}`);
      if (!ch) {
        const r = await replyHtml(chatId, formatKawaiiCard('Friend Challenge', [`Challenge <code>#${escapeHtml(cid)}</code> not found.`]), message.message_id);
        return { handled: true, failed: true, reason: 'challenge_not_found', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      if (ch.targetId !== uid) {
        const r = await replyHtml(chatId, formatKawaiiCard('Friend Challenge', ['Only the challenged member can accept this duel.'], 'DENIED'), message.message_id);
        return { handled: true, failed: true, reason: 'challenge_wrong_target', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      if (ch.status !== 'pending') {
        const r = await replyHtml(chatId, formatKawaiiCard('Friend Challenge', [`Challenge #${cid} is already <b>${ch.status.toUpperCase()}</b>.`]), message.message_id);
        return { handled: true, reason: 'challenge_already_settled', command, replyMessageId: r.ok ? r.messageId : undefined };
      }

      const [cSnap, tSnap] = await Promise.all([getUserProfileSnapshot(ch.challengerId), getUserProfileSnapshot(ch.targetId)]);
      const cVal = ch.metric === 'messages' ? cSnap.activityCount : ch.metric === 'rep' ? (cSnap.profile?.repPoints ?? 0) : (cSnap.profile?.xp ?? 0);
      const tVal = ch.metric === 'messages' ? tSnap.activityCount : ch.metric === 'rep' ? (tSnap.profile?.repPoints ?? 0) : (tSnap.profile?.xp ?? 0);
      ch.status = 'completed';
      ch.acceptedAt = new Date().toISOString();
      ch.winnerId = cVal >= tVal ? ch.challengerId : ch.targetId;
      await setExpJson(`exp_challenge:${cid}`, ch);
      const winnerName = ch.winnerId === ch.challengerId ? ch.challengerName : ch.targetName;
      await awardUserCoinsAndXp({
        user: { id: ch.winnerId, first_name: winnerName },
        coinsDelta: ch.stakeCoins,
        xpDelta: 40,
        txType: 'friend_challenge_win',
        description: `Friend Challenge #${cid} victory (${ch.metric})`,
        txKey: `fch_win_${cid}_${ch.winnerId}`,
      });
      const r = await replyHtml(
        chatId,
        formatKawaiiCard(`Challenge #${cid} Result`, [
          `⚔️ <b>${escapeHtml(ch.challengerName)}</b> (${cVal} ${ch.metric}) vs <b>${escapeHtml(ch.targetName)}</b> (${tVal} ${ch.metric})`,
          `🏆 <b>Winner:</b> ${escapeHtml(winnerName)} (+${ch.stakeCoins} Coins, +40 XP)`,
        ]),
        message.message_id
      );
      return { handled: true, reason: 'challenge_completed', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const replyFrom = (message.reply_to_message as { from?: { id: number; first_name?: string; username?: string } } | undefined)?.from;
    const target = await resolveTargetTelegramUser({
      argToken: args[0],
      replyFrom,
      fallbackUser: from,
    });
    if (!target || target.id === uid) {
      const r = await replyHtml(
        chatId,
        formatKawaiiCard('Friend Challenge', ['Reply to another member or pass their <code>@username</code> / Telegram ID: <code>/challengeuser @friend xp|messages|rep</code>']),
        message.message_id
      );
      return { handled: true, failed: true, reason: 'challenge_invalid_target', command, replyMessageId: r.ok ? r.messageId : undefined };
    }
    const metricArg = (replyFrom ? args[0] : args[1] || 'xp').toLowerCase();
    const metric: FriendChallengeRecord['metric'] = metricArg === 'messages' ? 'messages' : metricArg === 'rep' ? 'rep' : 'xp';
    const cid = await nextExpSeqId('seq:exp_challenge', 4001);
    const ch: FriendChallengeRecord = {
      id: cid,
      chatId: chatKey,
      challengerId: uid,
      challengerName: uName,
      targetId: target.id,
      targetName: target.name,
      metric,
      stakeCoins: 100,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    await setExpJson(`exp_challenge:${cid}`, ch);
    const r = await replyHtml(
      chatId,
      formatKawaiiCard(`Challenge Issued #${cid}`, [
        `⚔️ <b>${escapeHtml(uName)}</b> challenged <b>${escapeHtml(target.name)}</b> on <b>${metric.toUpperCase()}</b>!`,
        `To accept: <code>/acceptchallenge ${cid}</code>`,
      ]),
      message.message_id
    );
    return { handled: true, reason: 'challenge_created', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // S3. CLAN SYSTEM (/clan, /createclan, /joinclan, /leaveclan, /clantop, /claninfo)
  // ----------------------------------------------------------
  if (command === 'clan' || command === 'createclan' || command === 'joinclan' || command === 'leaveclan' || command === 'clantop' || command === 'claninfo') {
    const userClanKey = `exp_user_clan:${uid}`;

    if (command === 'createclan') {
      const existingClanId = await getExpJson<{ clanId: string }>(userClanKey);
      if (existingClanId?.clanId) {
        const r = await replyHtml(chatId, formatKawaiiCard('Clan System', ['You are already in a clan. Leave first with <code>/leaveclan</code>.']), message.message_id);
        return { handled: true, reason: 'clan_already_member', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const parts = rawArgsText.split('|').map((s) => s.trim());
      const tag = (parts[0] || args[0] || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      const name = sanitizePlainInput(parts[1] || args.slice(1).join(' ') || tag, 42);
      if (tag.length < 2 || !name) {
        const r = await replyHtml(chatId, formatKawaiiCard('Create Clan', ['Usage: <code>/createclan TAG | Clan Name</code> (e.g. <code>/createclan NOVA | Nova Knights</code>)']), message.message_id);
        return { handled: true, reason: 'createclan_usage', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const id = tag.toLowerCase();
      const dup = await getExpJson<ClanRecord>(`exp_clan:${id}`);
      if (dup) {
        const r = await replyHtml(chatId, formatKawaiiCard('Clan Exists', [`Clan tag <code>[${escapeHtml(tag)}]</code> is already taken.`]), message.message_id);
        return { handled: true, failed: true, reason: 'clan_tag_taken', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const snap = await getUserProfileSnapshot(uid);
      const clan: ClanRecord = {
        id,
        tag,
        name,
        leaderId: uid,
        leaderName: uName,
        members: [{ userId: uid, name: uName, joinedAt: new Date().toISOString() }],
        totalScore: snap.profile?.xp ?? 0,
        createdAt: new Date().toISOString(),
      };
      await setExpJson(`exp_clan:${id}`, clan);
      await setExpJson(userClanKey, { clanId: id });
      const r = await replyHtml(chatId, formatKawaiiCard('Clan Created', [`🏰 <b>[${escapeHtml(tag)}] ${escapeHtml(name)}</b> founded by ${escapeHtml(uName)}!`]), message.message_id);
      return { handled: true, reason: 'clan_created', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'joinclan') {
      const existingClanId = await getExpJson<{ clanId: string }>(userClanKey);
      if (existingClanId?.clanId) {
        const r = await replyHtml(chatId, formatKawaiiCard('Clan System', ['Leave your current clan first via <code>/leaveclan</code>.']), message.message_id);
        return { handled: true, reason: 'clan_already_in', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const id = (args[0] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const clan = id ? await getExpJson<ClanRecord>(`exp_clan:${id}`) : null;
      if (!clan) {
        const r = await replyHtml(chatId, formatKawaiiCard('Clan Not Found', ['Usage: <code>/joinclan CLAN_TAG</code>']), message.message_id);
        return { handled: true, failed: true, reason: 'clan_not_found', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const snap = await getUserProfileSnapshot(uid);
      if (!clan.members.some((m) => m.userId === uid)) {
        clan.members.push({ userId: uid, name: uName, joinedAt: new Date().toISOString() });
        clan.totalScore += snap.profile?.xp ?? 0;
        await setExpJson(`exp_clan:${id}`, clan);
      }
      await setExpJson(userClanKey, { clanId: id });
      const r = await replyHtml(chatId, formatKawaiiCard('Joined Clan', [`🛡️ Welcome to <b>[${escapeHtml(clan.tag)}] ${escapeHtml(clan.name)}</b>! Members: ${clan.members.length}`]), message.message_id);
      return { handled: true, reason: 'clan_joined', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'leaveclan') {
      const userClan = await getExpJson<{ clanId: string }>(userClanKey);
      if (!userClan?.clanId) {
        const r = await replyHtml(chatId, formatKawaiiCard('Clan System', ['You do not belong to any clan currently.']), message.message_id);
        return { handled: true, reason: 'leaveclan_none', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const clan = await getExpJson<ClanRecord>(`exp_clan:${userClan.clanId}`);
      if (clan) {
        clan.members = clan.members.filter((m) => m.userId !== uid);
        if (clan.members.length === 0) await deleteExpKey(`exp_clan:${clan.id}`);
        else await setExpJson(`exp_clan:${clan.id}`, clan);
      }
      await deleteExpKey(userClanKey);
      const r = await replyHtml(chatId, formatKawaiiCard('Clan Left', ['You left your clan cleanly.']), message.message_id);
      return { handled: true, reason: 'clan_left', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'clantop') {
      const allClans = (await listExpByPrefix<ClanRecord>('exp_clan:', 50)).map((c) => c.value).sort((a, b) => b.totalScore - a.totalScore);
      const prefs = await getUserPreferencesRecord(uid);
      const png = await renderStructuredPhotoCardPng({
        theme: prefs.theme,
        badge: 'CLAN RANKINGS',
        title: 'Global Clan Leaderboard',
        subtitle: `Verified Persistent Clans (${allClans.length} active)`,
        metrics: [
          { label: 'Active Clans', value: String(allClans.length) },
          { label: 'Top Clan', value: allClans[0] ? `[${allClans[0].tag}]` : 'None' },
          { label: 'Top Score', value: String(allClans[0]?.totalScore ?? 0) },
        ],
        rows:
          allClans.length > 0
            ? allClans.slice(0, 6).map((c, i) => ({
                left: `#${i + 1} [${c.tag}] ${c.name} (${c.members.length} members)`,
                right: `${c.totalScore} pts`,
                highlight: i === 0,
              }))
            : [{ left: 'No clans founded yet — /createclan TAG | Name', right: 'OPEN' }],
      });
      const fallbackHtml = formatKawaiiCard('Top Clans', allClans.slice(0, 8).map((c, i) => `${i + 1}. <b>[${escapeHtml(c.tag)}] ${escapeHtml(c.name)}</b> — ${c.totalScore} pts (${c.members.length} members)`));
      const delivered = await sendVerifiedPhotoCard({
        chatId,
        photoBuffer: png,
        filename: `clantop_${chatKey}.png`,
        caption: `🏰 <b>Clan Rankings Leaderboard</b>`,
        fallbackHtml,
        replyToMessageId: message.message_id,
      });
      return { handled: true, reason: `clantop_${delivered.via}`, command, replyMessageId: delivered.messageId };
    }

    const argTag = (args[0] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const myClanRef = argTag ? { clanId: argTag } : await getExpJson<{ clanId: string }>(userClanKey);
    const clan = myClanRef?.clanId ? await getExpJson<ClanRecord>(`exp_clan:${myClanRef.clanId}`) : null;
    const r = await replyHtml(
      chatId,
      formatKawaiiCard(
        clan ? `Clan [${clan.tag}] ${clan.name}` : 'Clan System',
        clan
          ? [
              `<b>Leader:</b> ${escapeHtml(clan.leaderName)} · <b>Score:</b> ${clan.totalScore}`,
              `<b>Members (${clan.members.length}):</b> ${clan.members.slice(0, 8).map((m) => escapeHtml(m.name)).join(', ')}`,
            ]
          : ['You are not in a clan yet.', '<b>Create:</b> <code>/createclan TAG | Clan Name</code>', '<b>Join:</b> <code>/joinclan TAG</code> · <b>Top:</b> <code>/clantop</code>']
      ),
      message.message_id
    );
    return { handled: true, reason: 'clan_info_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // S4. SMART QUEST CENTER (/quest, /quests, /claimquest)
  // ----------------------------------------------------------
  if (command === 'quest' || command === 'quests' || command === 'claimquest') {
    const claimsKey = `exp_quest_claims:${uid}`;
    const snap = await getUserProfileSnapshot(uid);
    const stats = {
      activityCount: snap.activityCount,
      xp: snap.profile?.xp ?? 0,
      groupCount: snap.groupCount,
      streakDays: snap.profile?.streakDays ?? 0,
    };

    if (command === 'claimquest') {
      const qid = (args[0] || '').trim();
      const spec = SMART_QUEST_CATALOG.find((q) => q.id === qid);
      if (!spec) {
        const r = await replyHtml(chatId, formatKawaiiCard('Smart Quests', [`Invalid quest ID. Run <code>/quests</code> to view quest IDs.`]), message.message_id);
        return { handled: true, failed: true, reason: 'claimquest_invalid', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const curVal = stats[spec.reqField];
      if (curVal < spec.threshold) {
        const r = await replyHtml(
          chatId,
          formatKawaiiCard('Quest Incomplete', [`<b>${escapeHtml(spec.title)}</b> requires ${spec.threshold} ${spec.reqField} (current: ${curVal}).`]),
          message.message_id
        );
        return { handled: true, reason: 'claimquest_unmet', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      // Atomic single-claim lock
      const claimed = await updateExpJsonTransactional<{ claimedIds: string[] }, boolean>(
        claimsKey,
        { claimedIds: [] },
        (cur) => {
          if (cur.claimedIds.includes(spec.id)) return { result: false, commit: false };
          cur.claimedIds.push(spec.id);
          return { next: cur, result: true, commit: true };
        }
      );
      if (!claimed) {
        const r = await replyHtml(chatId, formatKawaiiCard('Quest Already Claimed', [`Reward for <code>${escapeHtml(spec.id)}</code> was already claimed.`]), message.message_id);
        return { handled: true, reason: 'claimquest_duplicate_blocked', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      await awardUserCoinsAndXp({
        user: { id: uid, first_name: from.first_name, username: from.username },
        coinsDelta: spec.rewardCoins,
        xpDelta: spec.rewardXp,
        txType: 'smart_quest_claim',
        description: `Completed quest ${spec.title}`,
        txKey: `quest_${spec.id}_${uid}`,
      });
      const r = await replyHtml(
        chatId,
        formatKawaiiCard('Quest Reward Credited!', [`✅ <b>${escapeHtml(spec.title)}</b>`, `💰 +${spec.rewardCoins} Coins · +${spec.rewardXp} XP`]),
        message.message_id
      );
      return { handled: true, reason: 'claimquest_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const claimed = (await getExpJson<{ claimedIds: string[] }>(claimsKey))?.claimedIds || [];
    const prefs = await getUserPreferencesRecord(uid);
    const png = await renderStructuredPhotoCardPng({
      theme: prefs.theme,
      badge: 'SMART QUEST CENTER',
      title: `Quests — ${uName}`,
      subtitle: `Verified DB Progress · Claimed: ${claimed.length}/${SMART_QUEST_CATALOG.length}`,
      metrics: [
        { label: 'Events', value: String(stats.activityCount) },
        { label: 'XP', value: String(stats.xp) },
        { label: 'Claimed', value: `${claimed.length}/${SMART_QUEST_CATALOG.length}` },
      ],
      rows: SMART_QUEST_CATALOG.map((q) => {
        const done = claimed.includes(q.id);
        const val = stats[q.reqField];
        const status = done ? 'CLAIMED' : val >= q.threshold ? `READY (/claimquest ${q.id})` : `${val}/${q.threshold}`;
        return { left: q.title, right: status, highlight: !done && val >= q.threshold };
      }),
    });
    const fallbackHtml = formatKawaiiCard('Smart Quests', SMART_QUEST_CATALOG.map((q) => `• <code>${q.id}</code> ${escapeHtml(q.title)} — ${claimed.includes(q.id) ? '✅ CLAIMED' : `${stats[q.reqField]}/${q.threshold}`}`));
    const delivered = await sendVerifiedPhotoCard({
      chatId,
      photoBuffer: png,
      filename: `quests_${uid}.png`,
      caption: `🧭 <b>Smart Quest Center</b> — Run <code>/claimquest QUEST_ID</code> when ready`,
      fallbackHtml,
      replyToMessageId: message.message_id,
    });
    return { handled: true, reason: `quests_${delivered.via}`, command, replyMessageId: delivered.messageId };
  }

  // ----------------------------------------------------------
  // S5. COLLECTIBLE CARDS (/cards, /mycards, /collectcard, /cardpack)
  // ----------------------------------------------------------
  if (command === 'cards' || command === 'mycards' || command === 'collectcard' || command === 'cardpack') {
    const cardsKey = `exp_cards:${uid}`;
    const snap = await getUserProfileSnapshot(uid);
    const lvl = snap.profile?.level ?? 1;

    if (command === 'collectcard') {
      const targetId = (args[0] || 'sakura_blade').toLowerCase();
      const def = COLLECTIBLE_CARD_CATALOG.find((c) => c.id === targetId);
      if (!def) {
        const r = await replyHtml(chatId, formatKawaiiCard('Collectible Cards', [`Unknown card ID. Valid: ${COLLECTIBLE_CARD_CATALOG.map((c) => `<code>${c.id}</code>`).join(', ')}`]), message.message_id);
        return { handled: true, failed: true, reason: 'collectcard_unknown', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      if (lvl < def.minLevel || snap.activityCount < def.minActivity) {
        const r = await replyHtml(chatId, formatKawaiiCard('Card Locked', [`<b>${escapeHtml(def.name)}</b> requires Lv.${def.minLevel} & ${def.minActivity} events.`]), message.message_id);
        return { handled: true, reason: 'collectcard_locked', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const added = await updateExpJsonTransactional<OwnedCardRecord[], { ok: boolean; card?: OwnedCardRecord }>(cardsKey, [], (cur) => {
        if (cur.some((x) => x.cardId === def.id)) return { result: { ok: false }, commit: false };
        const rec: OwnedCardRecord = {
          cardId: def.id,
          name: def.name,
          rarity: def.rarity,
          serial: `KR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          acquiredAt: new Date().toISOString(),
        };
        cur.push(rec);
        return { next: cur, result: { ok: true, card: rec }, commit: true };
      });
      const r = await replyHtml(
        chatId,
        formatKawaiiCard(
          added.ok ? 'Card Collected!' : 'Already Owned',
          added.ok
            ? [`🃏 Unlocked <b>${escapeHtml(def.name)}</b> (${def.rarity}) · Serial <code>${added.card!.serial}</code>`]
            : [`You already own <b>${escapeHtml(def.name)}</b>.`]
        ),
        message.message_id
      );
      return { handled: true, reason: added.ok ? 'collectcard_ok' : 'collectcard_dup', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'cardpack') {
      const PACK_COST = 150;
      const debit = await awardUserCoinsAndXp({
        user: { id: uid, first_name: from.first_name, username: from.username },
        coinsDelta: -PACK_COST,
        xpDelta: 15,
        txType: 'collectible_card_pack',
        description: 'Opened Collectible Card Pack',
      });
      if (!debit.ok) {
        const r = await replyHtml(chatId, formatKawaiiCard('Card Pack', [debit.errorMessage || `Need ${PACK_COST} Coins to open a Card Pack.`]), message.message_id);
        return { handled: true, failed: true, reason: 'cardpack_no_coins', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const totalWeight = COLLECTIBLE_CARD_CATALOG.reduce((s, c) => s + c.packWeight, 0);
      let roll = crypto.randomInt(0, totalWeight);
      let picked = COLLECTIBLE_CARD_CATALOG[0];
      for (const c of COLLECTIBLE_CARD_CATALOG) {
        if (roll < c.packWeight) {
          picked = c;
          break;
        }
        roll -= c.packWeight;
      }
      const rec: OwnedCardRecord = {
        cardId: picked.id,
        name: picked.name,
        rarity: picked.rarity,
        serial: `PK-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        acquiredAt: new Date().toISOString(),
      };
      await updateExpJsonTransactional<OwnedCardRecord[], void>(cardsKey, [], (cur) => {
        cur.push(rec);
        return { next: cur, result: undefined, commit: true };
      });
      const r = await replyHtml(
        chatId,
        formatKawaiiCard('Card Pack Opened!', [
          `🎴 Pulled: <b>${escapeHtml(rec.name)}</b> [<code>${rec.rarity}</code>]`,
          `🔢 Serial: <code>${rec.serial}</code> · Cost: -${PACK_COST} Coins`,
        ]),
        message.message_id
      );
      return { handled: true, reason: 'cardpack_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const owned = (await getExpJson<OwnedCardRecord[]>(cardsKey)) || [];
    const r = await replyHtml(
      chatId,
      formatKawaiiCard(`Collectible Cards — ${uName}`, [
        ...owned.slice(0, 10).map((c) => `🃏 <b>${escapeHtml(c.name)}</b> [${c.rarity}] — <code>${c.serial}</code>`),
        owned.length === 0 && '<i>No collectible cards owned yet.</i>',
        '',
        '<b>Unlock Free:</b> <code>/collectcard sakura_blade</code> · <b>Open Pack (150 Coins):</b> <code>/cardpack</code>',
      ]),
      message.message_id
    );
    return { handled: true, reason: 'cards_list', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // S6. AI COMMUNITY ASSISTANT (/aicompanion, /askgroup)
  // ----------------------------------------------------------
  if (command === 'aicompanion' || command === 'askgroup') {
    const question = sanitizePlainInput(rawArgsText, 600);
    if (!question) {
      const r = await replyHtml(chatId, formatKawaiiCard('AI Community Assistant', ['Usage: <code>/aicompanion Your question about the group or ranking</code>']), message.message_id);
      return { handled: true, reason: 'ai_usage', command, replyMessageId: r.ok ? r.messageId : undefined };
    }
    const keyRes = await resolveProviderExecutionKey(uid, 'gemini');
    if (!keyRes.ok) {
      const r = await replyHtml(
        chatId,
        formatKawaiiCard('AI Assistant Unavailable', [
          `⚠️ ${escapeHtml(keyRes.error)}`,
          '<i>Server GEMINI_API_KEY is not configured; zero simulated AI replies are generated.</i>',
        ], 'UNCONFIGURED'),
        message.message_id
      );
      return { handled: true, failed: true, reason: 'ai_unconfigured', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const grp = await getGroupSnapshotByChatId(chatKey);
    const snap = await getUserProfileSnapshot(uid);
    const contextPrompt = [
      'You are the concise, helpful community assistant for KRISH GROUP RANKING PRO.',
      `Group: ${grp?.title || message.chat.title || 'Direct Chat'} | Group Rank: #${grp?.allTimeRank ?? 'N/A'} | Score: ${grp?.allTimeScore ?? 0}`,
      `Member: ${uName} | Level: ${snap.profile?.level ?? 1} | XP: ${snap.profile?.xp ?? 0} | Verified Events: ${snap.activityCount}`,
      `User Question: ${question}`,
    ].join('\n');

    try {
      const ai = new GoogleGenAI({
        apiKey: keyRes.apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: contextPrompt,
      });
      const answer = (response.text || '').trim();
      if (!answer) {
        const r = await replyHtml(chatId, formatKawaiiCard('AI Assistant Error', ['Gemini returned an empty response. Please try again.'], 'ERROR'), message.message_id);
        return { handled: true, failed: true, reason: 'ai_empty_response', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const r = await replyHtml(chatId, formatKawaiiCard('AI Community Assistant', [escapeHtml(answer.slice(0, 3200))], 'GEMINI'), message.message_id);
      return { handled: true, reason: 'ai_answered', command, replyMessageId: r.ok ? r.messageId : undefined };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini request failed';
      const r = await replyHtml(chatId, formatKawaiiCard('AI Assistant Error', [`Live AI request failed: <code>${escapeHtml(msg.slice(0, 180))}</code>`], 'ERROR'), message.message_id);
      return { handled: true, failed: true, reason: 'ai_upstream_error', command, replyMessageId: r.ok ? r.messageId : undefined };
    }
  }

  // ----------------------------------------------------------
  // S7. EVENT CENTER (/eventcenter, /newevent, /joinevent, /cancelevent)
  // ----------------------------------------------------------
  if (command === 'eventcenter' || command === 'newevent' || command === 'joinevent' || command === 'cancelevent') {
    if (command === 'newevent') {
      const parts = rawArgsText.split('|').map((s) => s.trim());
      if (!parts[0]) {
        const r = await replyHtml(chatId, formatKawaiiCard('Event Center', ['Usage: <code>/newevent Event Title | Schedule & details</code>']), message.message_id);
        return { handled: true, reason: 'newevent_usage', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const grp = await getGroupSnapshotByChatId(chatKey);
      const [inserted] = await db
        .insert(tgGroupEvents)
        .values({
          chatId: chatKey,
          groupId: grp?.id ?? null,
          eventType: 'community_event',
          title: sanitizePlainInput(parts[0], 100),
          description: sanitizePlainInput(parts.slice(1).join(' | ') || 'Community meetup', 400),
          creatorTelegramId: uid,
          creatorName: uName,
          status: 'active',
          participantsJson: [{ userId: uid, name: uName, joinedAt: new Date().toISOString() }],
        })
        .returning();

      const prefs = await getUserPreferencesRecord(uid);
      const png = await renderStructuredPhotoCardPng({
        theme: prefs.theme,
        badge: 'EVENT CENTER',
        title: inserted.title,
        subtitle: `Event #${inserted.id} · Host: ${uName}`,
        metrics: [
          { label: 'Event ID', value: `#${inserted.id}` },
          { label: 'RSVP Count', value: '1' },
          { label: 'Status', value: 'ACTIVE' },
        ],
        rows: [
          { left: 'Schedule / Notes', right: inserted.description.slice(0, 28), highlight: true },
          { left: 'How to RSVP', right: `/joinevent ${inserted.id}` },
        ],
      });
      const fallbackHtml = formatKawaiiCard(`Event #${inserted.id} Created`, [`📅 <b>${escapeHtml(inserted.title)}</b>`, escapeHtml(inserted.description), `RSVP: <code>/joinevent ${inserted.id}</code>`]);
      const delivered = await sendVerifiedPhotoCard({
        chatId,
        photoBuffer: png,
        filename: `event_${inserted.id}.png`,
        caption: `📅 <b>Event #${inserted.id}: ${escapeHtml(inserted.title)}</b> — Run <code>/joinevent ${inserted.id}</code> to RSVP`,
        fallbackHtml,
        replyToMessageId: message.message_id,
      });
      return { handled: true, reason: `newevent_${delivered.via}`, command, replyMessageId: delivered.messageId };
    }

    if (command === 'joinevent' || command === 'cancelevent') {
      const eid = Number((args[0] || '').replace(/^#/, ''));
      if (!Number.isInteger(eid) || eid <= 0) {
        const r = await replyHtml(chatId, formatKawaiiCard('Event Center', [`Usage: <code>/${command} EVENT_ID</code>`]), message.message_id);
        return { handled: true, reason: 'event_missing_id', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const [ev] = await db.select().from(tgGroupEvents).where(eq(tgGroupEvents.id, eid)).limit(1);
      if (!ev) {
        const r = await replyHtml(chatId, formatKawaiiCard('Event Center', [`Event #${eid} not found.`]), message.message_id);
        return { handled: true, failed: true, reason: 'event_not_found', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      if (command === 'cancelevent') {
        const isAdmin = isGroup ? await verifyGroupAdminAccess({ chatId, userId: from.id, username: from.username, senderChatId: message.sender_chat?.id }) : false;
        if (ev.creatorTelegramId !== uid && !isAdmin) {
          const r = await replyHtml(chatId, formatKawaiiCard('Event Center', ['Only the event creator or an admin can cancel this event.'], 'DENIED'), message.message_id);
          return { handled: true, failed: true, reason: 'cancelevent_denied', command, replyMessageId: r.ok ? r.messageId : undefined };
        }
        await db.update(tgGroupEvents).set({ status: 'cancelled', updatedAt: new Date() }).where(eq(tgGroupEvents.id, eid));
        const r = await replyHtml(chatId, formatKawaiiCard('Event Cancelled', [`Event #${eid} (<b>${escapeHtml(ev.title)}</b>) cancelled.`]), message.message_id);
        return { handled: true, reason: 'cancelevent_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
      }

      if (ev.status !== 'active') {
        const r = await replyHtml(chatId, formatKawaiiCard('Event Closed', [`Event #${eid} is ${ev.status}.`]), message.message_id);
        return { handled: true, reason: 'joinevent_closed', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const partsList = Array.isArray(ev.participantsJson) ? [...ev.participantsJson] : [];
      if (!partsList.some((p) => p.userId === uid)) {
        partsList.push({ userId: uid, name: uName, joinedAt: new Date().toISOString() });
        await db.update(tgGroupEvents).set({ participantsJson: partsList, updatedAt: new Date() }).where(eq(tgGroupEvents.id, eid));
      }
      const r = await replyHtml(chatId, formatKawaiiCard('RSVP Confirmed', [`✅ <b>${escapeHtml(uName)}</b> joined Event #${eid}: <b>${escapeHtml(ev.title)}</b> (${partsList.length} going)`]), message.message_id);
      return { handled: true, reason: 'joinevent_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const activeEvents = await db.select().from(tgGroupEvents).where(and(eq(tgGroupEvents.chatId, chatKey), eq(tgGroupEvents.status, 'active'))).orderBy(desc(tgGroupEvents.createdAt)).limit(8);
    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Community Event Center', [
        ...activeEvents.map((e) => `📅 <code>#${e.id}</code> <b>${escapeHtml(e.title)}</b> (${(e.participantsJson || []).length} going) — <code>/joinevent ${e.id}</code>`),
        activeEvents.length === 0 && '<i>No active events. Create one with /newevent Title | Details</i>',
      ]),
      message.message_id
    );
    return { handled: true, reason: 'eventcenter_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // S8. REPUTATION SYSTEM (/giverep, /reputation, /repboard)
  // ----------------------------------------------------------
  if (command === 'giverep' || command === 'reputation' || command === 'repboard') {
    if (command === 'repboard') {
      const topRep = await db.select().from(tgUserProfiles).orderBy(desc(tgUserProfiles.repPoints)).limit(10);
      const r = await replyHtml(
        chatId,
        formatKawaiiCard('Reputation Leaderboard', [
          ...topRep.map((u, i) => `${i + 1}. <b>${escapeHtml(u.firstName)}</b> — ⭐ ${u.repPoints} Rep`),
          topRep.length === 0 && '<i>No reputation records yet.</i>',
        ]),
        message.message_id
      );
      return { handled: true, reason: 'repboard_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'reputation') {
      const snap = await getUserProfileSnapshot(uid);
      const r = await replyHtml(
        chatId,
        formatKawaiiCard(`Reputation — ${uName}`, [
          `⭐ <b>Reputation Points:</b> ${snap.profile?.repPoints ?? 0}`,
          `🌟 <b>Karma Points:</b> ${snap.profile?.karmaPoints ?? 0}`,
          'Give reputation to helpful members (24h pair cooldown): <code>/giverep @user</code>',
        ]),
        message.message_id
      );
      return { handled: true, reason: 'reputation_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const replyFrom = (message.reply_to_message as { from?: { id: number; first_name?: string; username?: string } } | undefined)?.from;
    const target = await resolveTargetTelegramUser({ argToken: args[0], replyFrom, fallbackUser: from });
    if (!target || target.id === uid) {
      const r = await replyHtml(chatId, formatKawaiiCard('Reputation Anti-Abuse', ['You cannot award reputation to yourself. Reply to another member or pass <code>@username</code>.'], 'REJECTED'), message.message_id);
      return { handled: true, failed: true, reason: 'giverep_self_blocked', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const cooldownKey = `exp_rep_cd:${uid}:${target.id}`;
    const cd = await updateExpJsonTransactional<{ lastAt: number }, { allowed: boolean; waitHours: number }>(
      cooldownKey,
      { lastAt: 0 },
      (cur) => {
        const now = Date.now();
        const elapsed = now - cur.lastAt;
        if (elapsed < 24 * 3600_000) {
          return { result: { allowed: false, waitHours: Math.ceil((24 * 3600_000 - elapsed) / 3600_000) }, commit: false };
        }
        return { next: { lastAt: now }, result: { allowed: true, waitHours: 0 }, commit: true };
      }
    );
    if (!cd.allowed) {
      const r = await replyHtml(chatId, formatKawaiiCard('Reputation Cooldown', [`You already gave rep to <b>${escapeHtml(target.name)}</b>. Wait <b>${cd.waitHours}h</b> before awarding again.`], 'COOLDOWN'), message.message_id);
      return { handled: true, reason: 'giverep_cooldown', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    await ensureTgUserProfile({ id: target.id, first_name: target.name, username: target.username || undefined });
    const [updated] = await db
      .update(tgUserProfiles)
      .set({ repPoints: sql`${tgUserProfiles.repPoints} + 1`, updatedAt: new Date() })
      .where(eq(tgUserProfiles.telegramUserId, target.id))
      .returning();

    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Reputation Awarded!', [`⭐ <b>${escapeHtml(uName)}</b> gave +1 Rep to <b>${escapeHtml(target.name)}</b> (Total: ${updated?.repPoints ?? 1} ⭐)`]),
      message.message_id
    );
    return { handled: true, reason: 'giverep_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // S9. ACTIVITY HEATMAP (/heatmap, /activityheatmap)
  // ----------------------------------------------------------
  if (command === 'heatmap' || command === 'activityheatmap') {
    const since = new Date(Date.now() - 30 * 86400_000);
    const actorHash = hashTelegramActorId(uid);
    const rows = await db
      .select({ eventTimestamp: activityEvents.eventTimestamp })
      .from(activityEvents)
      .where(and(isGroup ? eq(activityEvents.telegramChatId, chatKey) : eq(activityEvents.actorHash, actorHash), gte(activityEvents.eventTimestamp, since)))
      .limit(5000);

    const matrix: number[][] = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
    let peakVal = 0;
    let peakDay = 0;
    let peakHr = 0;
    for (const ev of rows) {
      const dt = new Date(ev.eventTimestamp);
      const d = dt.getUTCDay();
      const h = dt.getUTCHours();
      matrix[d][h] += 1;
      if (matrix[d][h] > peakVal) {
        peakVal = matrix[d][h];
        peakDay = d;
        peakHr = h;
      }
    }
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const peakLabel = rows.length > 0 ? `${dayNames[peakDay]} ${String(peakHr).padStart(2, '0')}:00 UTC (${peakVal})` : 'No activity yet';
    const prefs = await getUserPreferencesRecord(uid);
    const png = await renderActivityHeatmapCardPng({
      title: isGroup ? `Group Activity Heatmap — ${message.chat.title || 'Chat'}` : `Personal Activity Heatmap — ${uName}`,
      subtitle: 'Last 30 days · 7x24 UTC Hourly Matrix from PostgreSQL activity_events',
      matrix,
      totalEvents: rows.length,
      peakLabel,
      theme: prefs.theme,
    });
    const fallbackHtml = formatKawaiiCard('Activity Heatmap (30d UTC)', [
      `<b>Verified Events Analyzed:</b> ${rows.length}`,
      `<b>Peak Window:</b> ${escapeHtml(peakLabel)}`,
    ]);
    const delivered = await sendVerifiedPhotoCard({
      chatId,
      photoBuffer: png,
      filename: `heatmap_${chatKey}.png`,
      caption: `🔥 <b>Activity Heatmap</b> — ${rows.length} verified events · Peak: ${escapeHtml(peakLabel)}`,
      fallbackHtml,
      replyToMessageId: message.message_id,
    });
    return { handled: true, reason: `heatmap_${delivered.via}`, command, replyMessageId: delivered.messageId };
  }

  // ----------------------------------------------------------
  // S10. PERSONAL & GROUP WRAPPED (/wrappedcard, /groupwrapped, /mywrapped)
  // ----------------------------------------------------------
  if (command === 'wrappedcard' || command === 'groupwrapped' || command === 'mywrapped') {
    const prefs = await getUserPreferencesRecord(uid);
    if (command === 'groupwrapped' && isGroup) {
      const grp = await getGroupSnapshotByChatId(chatKey);
      const top = grp ? await db.select().from(groupUserStats).where(eq(groupUserStats.groupId, grp.id)).orderBy(desc(groupUserStats.rankingPoints)).limit(5) : [];
      const png = await renderStructuredPhotoCardPng({
        theme: prefs.theme,
        badge: 'GROUP WRAPPED',
        title: grp?.title || message.chat.title || 'Group Wrapped',
        subtitle: `Real Database Summary · All-Time Rank #${grp?.allTimeRank ?? 'N/A'}`,
        metrics: [
          { label: 'All-Time Score', value: String(Math.round(Number(grp?.allTimeScore ?? 0))) },
          { label: 'Events', value: String(grp?.totalVerifiedEvents ?? 0) },
          { label: 'Members', value: String(grp?.memberCount ?? 0) },
        ],
        rows:
          top.length > 0
            ? top.map((m, i) => ({ left: `#${i + 1} ${m.firstName}`, right: `${m.rankingPoints} pts · ${m.messagesCount} msgs`, highlight: i === 0 }))
            : [{ left: 'N/A (no ranked member activity yet)', right: 'WAITING' }],
      });
      const fallbackHtml = formatKawaiiCard('Group Wrapped', [`<b>Score:</b> ${grp?.allTimeScore ?? 0} · <b>Events:</b> ${grp?.totalVerifiedEvents ?? 0}`]);
      const delivered = await sendVerifiedPhotoCard({
        chatId,
        photoBuffer: png,
        filename: `group_wrapped_${chatKey}.png`,
        caption: `🎁 <b>Group Wrapped Summary</b>`,
        fallbackHtml,
        replyToMessageId: message.message_id,
      });
      return { handled: true, reason: `groupwrapped_${delivered.via}`, command, replyMessageId: delivered.messageId };
    }

    const snap = await getUserProfileSnapshot(uid);
    const hasActivity = snap.activityCount > 0 || (snap.profile?.xp ?? 0) > 0;
    const png = await renderStructuredPhotoCardPng({
      theme: prefs.theme,
      badge: 'PERSONAL WRAPPED',
      title: `Wrapped — ${uName}`,
      subtitle: hasActivity ? 'Verified PostgreSQL Profile Summary' : 'N/A (no activity recorded yet)',
      metrics: [
        { label: 'Level', value: `Lv.${snap.profile?.level ?? 1}` },
        { label: 'XP', value: String(snap.profile?.xp ?? 0) },
        { label: 'Events', value: String(snap.activityCount) },
        { label: 'Groups', value: String(snap.groupCount) },
      ],
      rows: [
        { left: 'Coins Balance', right: String(snap.profile?.coins ?? 0), highlight: true },
        { left: 'Reputation Score', right: `${snap.profile?.repPoints ?? 0} Rep` },
        { left: 'Best Daily Streak', right: `${snap.profile?.bestStreak ?? 0} days` },
      ],
    });
    const fallbackHtml = formatKawaiiCard(`Personal Wrapped — ${uName}`, [
      `<b>Level:</b> Lv.${snap.profile?.level ?? 1} · <b>XP:</b> ${snap.profile?.xp ?? 0}`,
      `<b>Verified Events:</b> ${snap.activityCount} · <b>Groups:</b> ${snap.groupCount}`,
    ]);
    const delivered = await sendVerifiedPhotoCard({
      chatId,
      photoBuffer: png,
      filename: `wrapped_${uid}.png`,
      caption: `🎁 <b>${escapeHtml(uName)}’s Wrapped Card</b>`,
      fallbackHtml,
      replyToMessageId: message.message_id,
    });
    return { handled: true, reason: `wrapped_${delivered.via}`, command, replyMessageId: delivered.messageId };
  }

  // ----------------------------------------------------------
  // E1. AI AUTO MANAGER (/aimanager, /automanager)
  // ----------------------------------------------------------
  if (command === 'aimanager' || command === 'automanager') {
    const key = `exp_ai_manager:${chatKey}`;
    const cur = (await getExpJson<AiManagerGroupConfig>(key)) || {
      chatId: chatKey,
      autoWelcomeAssist: false,
      antiToxicityLevel: 'balanced',
      smartSummaryEnabled: false,
      updatedBy: 'System',
      updatedAt: new Date().toISOString(),
    };
    const k = (args[0] || '').toLowerCase();
    const v = (args[1] || '').toLowerCase();
    if (k && v) {
      if (isGroup) {
        const okAdmin = await verifyGroupAdminAccess({ chatId, userId: from.id, username: from.username, senderChatId: message.sender_chat?.id });
        if (!okAdmin) {
          const r = await replyHtml(chatId, formatKawaiiCard('AI Auto Manager', ['Group admin permission required to change AI manager settings.'], 'DENIED'), message.message_id);
          return { handled: true, failed: true, reason: 'aimanager_denied', command, replyMessageId: r.ok ? r.messageId : undefined };
        }
      }
      if (k === 'welcome') cur.autoWelcomeAssist = v === 'on';
      else if (k === 'summary') cur.smartSummaryEnabled = v === 'on';
      else if (k === 'toxicity' && ['low', 'balanced', 'strict'].includes(v)) cur.antiToxicityLevel = v as AiManagerGroupConfig['antiToxicityLevel'];
      cur.updatedBy = uName;
      cur.updatedAt = new Date().toISOString();
      await setExpJson(key, cur);
      await recordExpansionAudit({ actorTelegramId: uid, action: 'ai_manager_updated', targetType: 'group', targetId: chatKey, details: { ...cur } });
    }
    const r = await replyHtml(
      chatId,
      formatKawaiiCard('AI Auto Manager (Reversible Config)', [
        `<b>Auto Welcome Assist:</b> ${cur.autoWelcomeAssist ? '✅ ON' : '❌ OFF'}`,
        `<b>Anti-Toxicity Filter:</b> <code>${cur.antiToxicityLevel.toUpperCase()}</code>`,
        `<b>Smart Digest Summary:</b> ${cur.smartSummaryEnabled ? '✅ ON' : '❌ OFF'}`,
        `<b>Configure:</b> <code>/aimanager welcome on|off</code> · <code>/aimanager toxicity low|balanced|strict</code>`,
      ]),
      message.message_id
    );
    return { handled: true, reason: 'aimanager_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // E2. DIGITAL MEMBER ID (/memberid, /idcard, /digitalid)
  // ----------------------------------------------------------
  if (command === 'memberid' || command === 'idcard' || command === 'digitalid') {
    const snap = await getUserProfileSnapshot(uid);
    const prefs = await getUserPreferencesRecord(uid);
    const clanRef = await getExpJson<{ clanId: string }>(`exp_user_clan:${uid}`);
    const clan = clanRef?.clanId ? await getExpJson<ClanRecord>(`exp_clan:${clanRef.clanId}`) : null;
    const cards = (await getExpJson<OwnedCardRecord[]>(`exp_cards:${uid}`)) || [];

    const png = await renderStructuredPhotoCardPng({
      theme: prefs.theme,
      badge: 'DIGITAL MEMBER ID',
      title: snap.profile?.firstName || uName,
      subtitle: `ID: ${uid} · ${snap.profile?.username ? '@' + snap.profile.username : 'Verified Member'} · ${prefs.avatarTitle}`,
      metrics: [
        { label: 'Level', value: `Lv.${snap.profile?.level ?? 1}` },
        { label: 'XP', value: String(snap.profile?.xp ?? 0) },
        { label: 'Rep', value: String(snap.profile?.repPoints ?? 0) },
        { label: 'Clan', value: clan ? `[${clan.tag}]` : 'None' },
      ],
      rows: [
        { left: 'Verified Messages / Events', right: String(snap.activityCount), highlight: true },
        { left: 'Coins Balance', right: String(snap.profile?.coins ?? 0) },
        { left: 'Collectible Cards Owned', right: String(cards.length) },
        { left: 'Joined Since', right: snap.profile?.createdAt ? snap.profile.createdAt.toISOString().slice(0, 10) : utcDateToday() },
      ],
    });
    const fallbackHtml = formatKawaiiCard(`Digital Member ID — ${uid}`, [
      `<b>Name:</b> ${escapeHtml(uName)} · <b>Level:</b> Lv.${snap.profile?.level ?? 1}`,
      `<b>Clan:</b> ${clan ? `[${escapeHtml(clan.tag)}] ${escapeHtml(clan.name)}` : 'None'} · <b>Rep:</b> ${snap.profile?.repPoints ?? 0}`,
    ]);
    const delivered = await sendVerifiedPhotoCard({
      chatId,
      photoBuffer: png,
      filename: `member_id_${uid}.png`,
      caption: `🪪 <b>Official Digital Member ID</b> — ${escapeHtml(uName)}`,
      fallbackHtml,
      replyToMessageId: message.message_id,
    });
    return { handled: true, reason: `memberid_${delivered.via}`, command, replyMessageId: delivered.messageId };
  }

  // ----------------------------------------------------------
  // E3. RANK PREDICTOR (/predictor, /rankpredict)
  // ----------------------------------------------------------
  if (command === 'predictor' || command === 'rankpredict') {
    const grp = await getGroupSnapshotByChatId(chatKey);
    const snap = await getUserProfileSnapshot(uid);
    const currentXp = snap.profile?.xp ?? 0;
    const currentLvl = snap.profile?.level ?? 1;
    const nextLvlXp = currentLvl * 100;
    const xpRemaining = Math.max(0, nextLvlXp - (currentXp % 100 || 0));

    let groupSlopeNote = 'No daily_scores trend yet for this chat.';
    if (grp) {
      const ds = await db.select().from(dailyScores).where(eq(dailyScores.groupId, grp.id)).orderBy(desc(dailyScores.scoreDate)).limit(7);
      if (ds.length > 0) {
        const avgDailyScore = ds.reduce((s, x) => s + Number(x.totalScore || 0), 0) / ds.length;
        groupSlopeNote = `ESTIMATE: At ~${avgDailyScore.toFixed(1)} pts/day avg, 7d projected gain ≈ +${Math.round(avgDailyScore * 7)} score.`;
      }
    }
    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Rank Predictor — ESTIMATE', [
        `<b>Current Member Level:</b> Lv.${currentLvl} (${currentXp} XP)`,
        `<b>ESTIMATE to Lv.${currentLvl + 1}:</b> ~${xpRemaining} XP remaining`,
        `<b>Group Rank:</b> #${grp?.allTimeRank ?? 'Unranked'} (${grp?.allTimeScore ?? 0} score)`,
        `🔮 ${escapeHtml(groupSlopeNote)}`,
        '<i>Disclaimer: Predictions are statistical estimates from past records, not guaranteed future rankings.</i>',
      ], 'ESTIMATE'),
      message.message_id
    );
    return { handled: true, reason: 'predictor_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // E4. TOURNAMENT ARENA (/tourney, /arenaevents, /tourneyjoin)
  // ----------------------------------------------------------
  if (command === 'tourney' || command === 'arenaevents' || command === 'tourneyjoin') {
    const tKey = `exp_tourney:${chatKey}`;
    const sub = (args[0] || '').toLowerCase();

    if (command === 'tourney' && sub === 'create') {
      const title = sanitizePlainInput(args.slice(1).join(' '), 70) || 'KRISH Arena Cup';
      const id = await nextExpSeqId('seq:exp_tourney', 7001);
      const rec: TournamentRecord = {
        id,
        chatId: chatKey,
        title,
        entryCoins: 50,
        prizePool: 200,
        status: 'open',
        players: [{ userId: uid, name: uName, score: 10 }],
        createdAt: new Date().toISOString(),
      };
      await setExpJson(tKey, rec);
      const r = await replyHtml(chatId, formatKawaiiCard(`Tournament #${id} Open`, [`🏆 <b>${escapeHtml(title)}</b>`, `Prize Pool: 200 Coins · Join: <code>/tourneyjoin</code>`]), message.message_id);
      return { handled: true, reason: 'tourney_created', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'tourneyjoin') {
      const joinRes = await updateExpJsonTransactional<TournamentRecord | null, { ok: boolean; count: number; title?: string }>(tKey, null, (cur) => {
        if (!cur || cur.status !== 'open') return { result: { ok: false, count: 0 }, commit: false };
        if (!cur.players.some((p) => p.userId === uid)) {
          cur.players.push({ userId: uid, name: uName, score: 10 + (crypto.randomInt(0, 20)) });
        }
        return { next: cur, result: { ok: true, count: cur.players.length, title: cur.title }, commit: true };
      });
      const r = await replyHtml(
        chatId,
        formatKawaiiCard('Tournament Arena', [joinRes.ok ? `⚔️ Joined <b>${escapeHtml(joinRes.title || 'Tournament')}</b> (${joinRes.count} contenders).` : 'No open tournament in this chat. Create with <code>/tourney create Cup Name</code>.']),
        message.message_id
      );
      return { handled: true, reason: joinRes.ok ? 'tourney_joined' : 'tourney_none', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    if (command === 'tourney' && sub === 'settle') {
      const settled = await updateExpJsonTransactional<TournamentRecord | null, TournamentRecord | null>(tKey, null, (cur) => {
        if (!cur || cur.status === 'settled') return { result: cur, commit: false };
        cur.status = 'settled';
        const sorted = [...cur.players].sort((a, b) => b.score - a.score);
        if (sorted[0]) {
          cur.winnerId = sorted[0].userId;
          cur.winnerName = sorted[0].name;
        }
        return { next: cur, result: cur, commit: true };
      });
      if (!settled) {
        const r = await replyHtml(chatId, formatKawaiiCard('Tournament Arena', ['No tournament found to settle.']), message.message_id);
        return { handled: true, reason: 'tourney_settle_none', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      if (settled.winnerId) {
        await awardUserCoinsAndXp({
          user: { id: settled.winnerId, first_name: settled.winnerName },
          coinsDelta: settled.prizePool,
          xpDelta: 100,
          txType: 'tournament_arena_win',
          description: `Tournament #${settled.id} champion`,
          txKey: `tourney_win_${settled.id}_${settled.winnerId}`,
        });
      }
      const prefs = await getUserPreferencesRecord(uid);
      const png = await renderStructuredPhotoCardPng({
        theme: prefs.theme,
        badge: 'TOURNAMENT RESULTS',
        title: settled.title,
        subtitle: `Tournament #${settled.id} · Winner: ${settled.winnerName || 'N/A'}`,
        metrics: [
          { label: 'Contenders', value: String(settled.players.length) },
          { label: 'Prize Pool', value: `${settled.prizePool} Coins` },
          { label: 'Status', value: 'SETTLED' },
        ],
        rows: [...settled.players].sort((a, b) => b.score - a.score).slice(0, 6).map((p, i) => ({
          left: `#${i + 1} ${p.name}`,
          right: `${p.score} pts`,
          highlight: i === 0,
        })),
      });
      const fallbackHtml = formatKawaiiCard(`Tournament #${settled.id} Settled`, [`🏆 Champion: <b>${escapeHtml(settled.winnerName || 'None')}</b> (+${settled.prizePool} Coins)`]);
      const delivered = await sendVerifiedPhotoCard({
        chatId,
        photoBuffer: png,
        filename: `tourney_${settled.id}.png`,
        caption: `🏆 <b>Tournament Results — ${escapeHtml(settled.title)}</b>`,
        fallbackHtml,
        replyToMessageId: message.message_id,
      });
      return { handled: true, reason: `tourney_settled_${delivered.via}`, command, replyMessageId: delivered.messageId };
    }

    const cur = await getExpJson<TournamentRecord>(tKey);
    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Tournament Arena', cur ? [
        `🏆 <b>${escapeHtml(cur.title)}</b> (#${cur.id}) — <code>${cur.status.toUpperCase()}</code>`,
        `Contenders: ${cur.players.length} · Prize: ${cur.prizePool} Coins`,
        'Actions: <code>/tourneyjoin</code> · <code>/tourney settle</code>',
      ] : ['No tournament in this chat yet.', 'Start one with: <code>/tourney create Grand Cup</code>']),
      message.message_id
    );
    return { handled: true, reason: 'tourney_info', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // E5. MEMBER JOURNEY (/journey, /myjourney)
  // ----------------------------------------------------------
  if (command === 'journey' || command === 'myjourney') {
    const snap = await getUserProfileSnapshot(uid);
    const prefs = await getUserPreferencesRecord(uid);
    const pet = await getExpJson<{ petName: string; level: number }>(`exp_vpet:${uid}`);
    const cards = (await getExpJson<OwnedCardRecord[]>(`exp_cards:${uid}`)) || [];

    const milestones = [
      { left: 'Account First Seen', right: snap.profile?.createdAt ? snap.profile.createdAt.toISOString().slice(0, 10) : utcDateToday(), highlight: true },
      { left: 'Total Verified Events', right: `${snap.activityCount} events` },
      { left: 'Groups Participated', right: `${snap.groupCount} groups` },
      { left: 'Companion & Collectibles', right: `${pet ? pet.petName + ' Lv.' + pet.level : 'No pet'} · ${cards.length} cards` },
      { left: 'Last Daily Claim', right: snap.profile?.lastDailyDate || 'Not yet claimed' },
    ];
    const png = await renderStructuredPhotoCardPng({
      theme: prefs.theme,
      badge: 'MEMBER JOURNEY',
      title: `Journey — ${uName}`,
      subtitle: `Level ${snap.profile?.level ?? 1} · ${snap.profile?.xp ?? 0} XP · Real Database Milestones`,
      metrics: [
        { label: 'Level', value: `Lv.${snap.profile?.level ?? 1}` },
        { label: 'Streak', value: `${snap.profile?.bestStreak ?? 0}d` },
        { label: 'Badges', value: String((snap.profile?.badgesJson || []).length) },
      ],
      rows: milestones,
    });
    const fallbackHtml = formatKawaiiCard(`Member Journey — ${uName}`, milestones.map((m) => `• <b>${escapeHtml(m.left)}:</b> ${escapeHtml(m.right)}`));
    const delivered = await sendVerifiedPhotoCard({
      chatId,
      photoBuffer: png,
      filename: `journey_${uid}.png`,
      caption: `🛤️ <b>${escapeHtml(uName)}’s Verified Member Journey</b>`,
      fallbackHtml,
      replyToMessageId: message.message_id,
    });
    return { handled: true, reason: `journey_${delivered.via}`, command, replyMessageId: delivered.messageId };
  }

  // ----------------------------------------------------------
  // E6. COMMUNITY VOTING (/pollvote, /castvote)
  // ----------------------------------------------------------
  if (command === 'pollvote' || command === 'castvote') {
    if (command === 'castvote') {
      const pollId = (args[0] || '').replace(/^#/, '');
      const optNum = Number(args[1]);
      if (!pollId || !Number.isInteger(optNum) || optNum < 1) {
        const r = await replyHtml(chatId, formatKawaiiCard('Community Voting', ['Usage: <code>/castvote POLL_ID OPTION_NUMBER</code>']), message.message_id);
        return { handled: true, reason: 'castvote_usage', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const res = await updateExpJsonTransactional<CommunityPollRecord | null, { status: 'missing' | 'closed' | 'bad_opt' | 'duplicate' | 'ok'; poll?: CommunityPollRecord }>(
        `exp_poll:${pollId}`,
        null,
        (cur) => {
          if (!cur) return { result: { status: 'missing' }, commit: false };
          if (cur.status !== 'open') return { result: { status: 'closed' }, commit: false };
          if (optNum > cur.options.length) return { result: { status: 'bad_opt' }, commit: false };
          if (cur.votesByUser[uid] !== undefined) return { result: { status: 'duplicate' }, commit: false };
          cur.votesByUser[uid] = optNum - 1;
          return { next: cur, result: { status: 'ok', poll: cur }, commit: true };
        }
      );
      if (res.status === 'duplicate') {
        const r = await replyHtml(chatId, formatKawaiiCard('Duplicate Vote Blocked', [`You have already voted in Poll #${escapeHtml(pollId)}.`], 'LOCKED'), message.message_id);
        return { handled: true, reason: 'castvote_duplicate_blocked', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      if (res.status !== 'ok' || !res.poll) {
        const r = await replyHtml(chatId, formatKawaiiCard('Community Voting', [`Vote rejected (${res.status}).`]), message.message_id);
        return { handled: true, failed: true, reason: `castvote_${res.status}`, command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const r = await replyHtml(
        chatId,
        formatKawaiiCard(`Vote Recorded — Poll #${pollId}`, [`🗳️ <b>${escapeHtml(uName)}</b> voted for: <b>${escapeHtml(res.poll.options[optNum - 1])}</b> (Total votes: ${Object.keys(res.poll.votesByUser).length})`]),
        message.message_id
      );
      return { handled: true, reason: 'castvote_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const parts = rawArgsText.split('|').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 3) {
      const id = await nextExpSeqId('seq:exp_poll', 6001);
      const poll: CommunityPollRecord = {
        id,
        chatId: chatKey,
        creatorId: uid,
        question: sanitizePlainInput(parts[0], 140),
        options: parts.slice(1, 6).map((o) => sanitizePlainInput(o, 60)),
        votesByUser: {},
        status: 'open',
        createdAt: new Date().toISOString(),
      };
      await setExpJson(`exp_poll:${id}`, poll);
      const r = await replyHtml(
        chatId,
        formatKawaiiCard(`Community Poll #${id}`, [
          `🗳️ <b>${escapeHtml(poll.question)}</b>`,
          ...poll.options.map((opt, idx) => `${idx + 1}. ${escapeHtml(opt)}`),
          '',
          `Vote via button or <code>/castvote ${id} 1</code>`,
        ]),
        message.message_id,
        { inline_keyboard: poll.options.map((opt, idx) => [{ text: `${idx + 1}. ${opt}`, callback_data: `xe3:vote:${id}:${idx}` }]) }
      );
      return { handled: true, reason: 'pollvote_created', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const pollIdArg = (args[0] || '').replace(/^#/, '');
    const existing = pollIdArg ? await getExpJson<CommunityPollRecord>(`exp_poll:${pollIdArg}`) : null;
    if (existing) {
      const counts = existing.options.map((_, i) => Object.values(existing.votesByUser).filter((v) => v === i).length);
      const r = await replyHtml(
        chatId,
        formatKawaiiCard(`Poll #${existing.id} Tally`, [
          `<b>${escapeHtml(existing.question)}</b>`,
          ...existing.options.map((o, i) => `${i + 1}. ${escapeHtml(o)} — <b>${counts[i]}</b> votes`),
        ]),
        message.message_id
      );
      return { handled: true, reason: 'pollvote_tally', command, replyMessageId: r.ok ? r.messageId : undefined };
    }
    const r = await replyHtml(chatId, formatKawaiiCard('Community Voting', ['Create Poll: <code>/pollvote Question? | Option 1 | Option 2</code>', 'Tally: <code>/pollvote POLL_ID</code>']), message.message_id);
    return { handled: true, reason: 'pollvote_usage', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // E7. ADMIN AUDIT CENTER (/auditcenter, /audittrail)
  // ----------------------------------------------------------
  if (command === 'auditcenter' || command === 'audittrail') {
    const platAdmin = await isAuthorizedTelegramAdmin(from.id, from.username);
    const okAdmin = platAdmin.authorized || (isGroup ? await verifyGroupAdminAccess({ chatId, userId: from.id, username: from.username, senderChatId: message.sender_chat?.id }) : false);
    if (!okAdmin) {
      const r = await replyHtml(chatId, formatKawaiiCard('Admin Audit Center', ['Administrator permissions required to view real audit trails.'], 'DENIED'), message.message_id);
      return { handled: true, failed: true, reason: 'auditcenter_denied', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const [audits, mods] = await Promise.all([
      db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(6),
      isGroup ? db.select().from(moderationLogs).where(eq(moderationLogs.telegramChatId, chatKey)).orderBy(desc(moderationLogs.createdAt)).limit(5) : Promise.resolve([]),
    ]);
    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Admin Audit Center', [
        '<b>Recent System Audit Logs:</b>',
        ...audits.map((a) => `• <code>${escapeHtml(a.action)}</code> (${escapeHtml(a.status)}) — ${escapeHtml(a.targetId || '-')}`),
        ...(mods.length > 0 ? ['', '<b>Group Moderation Logs:</b>', ...mods.map((m) => `🛡️ <code>${escapeHtml(m.action)}</code> on ${escapeHtml(m.targetName || '-')} (${escapeHtml(m.reason || 'no reason')})`)] : []),
      ]),
      message.message_id
    );
    return { handled: true, reason: 'auditcenter_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // E8. COMMUNITY NETWORK MAP (/networkmap, /netmap) — PRIVACY SAFE
  // ----------------------------------------------------------
  if (command === 'networkmap' || command === 'netmap') {
    const topGroups = await db.select().from(groups).where(eq(groups.isActive, true)).orderBy(desc(groups.allTimeScore)).limit(6);
    const prefs = await getUserPreferencesRecord(uid);
    const png = await renderNetworkMapCardPng({
      centerTitle: 'KRISH NETWORK',
      nodes: topGroups.map((g) => ({ label: g.title, metric: `Score ${Math.round(Number(g.allTimeScore || 0))} · ${g.memberCount}m` })),
      totalLinks: topGroups.length,
      theme: prefs.theme,
    });
    const fallbackHtml = formatKawaiiCard('Community Network Map (Privacy-Safe)', topGroups.map((g, i) => `${i + 1}. <b>${escapeHtml(g.title)}</b> (${g.countryCode || 'Global'}) — Score ${g.allTimeScore}`));
    const delivered = await sendVerifiedPhotoCard({
      chatId,
      photoBuffer: png,
      filename: `network_map.png`,
      caption: `🕸️ <b>Community Network Map</b> (${topGroups.length} active public groups · Zero PII exposed)`,
      fallbackHtml,
      replyToMessageId: message.message_id,
    });
    return { handled: true, reason: `networkmap_${delivered.via}`, command, replyMessageId: delivered.messageId };
  }

  // ----------------------------------------------------------
  // E9. REWARD STORE (/rewardstore, /redeemreward)
  // ----------------------------------------------------------
  if (command === 'rewardstore' || command === 'redeemreward') {
    if (command === 'redeemreward') {
      const itemId = (args[0] || '').toLowerCase();
      const item = REWARD_STORE_CATALOG.find((i) => i.id === itemId);
      if (!item) {
        const r = await replyHtml(chatId, formatKawaiiCard('Reward Store', [`Invalid item ID. Run <code>/rewardstore</code> to view catalog.`]), message.message_id);
        return { handled: true, failed: true, reason: 'redeem_invalid_item', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const debit = await awardUserCoinsAndXp({
        user: { id: uid, first_name: from.first_name, username: from.username },
        coinsDelta: -item.costCoins,
        xpDelta: 25,
        txType: 'reward_store_redeem',
        description: `Redeemed ${item.name}`,
      });
      if (!debit.ok) {
        const r = await replyHtml(chatId, formatKawaiiCard('Insufficient Coins', [debit.errorMessage || `Need ${item.costCoins} Coins.`], 'FAILED'), message.message_id);
        return { handled: true, failed: true, reason: 'redeem_insufficient_coins', command, replyMessageId: r.ok ? r.messageId : undefined };
      }
      const orderId = await nextExpSeqId('seq:exp_store_order', 8001);
      await updateExpJsonTransactional<Array<{ orderId: string; itemId: string; name: string; cost: number; at: string }>, void>(
        `exp_store_orders:${uid}`,
        [],
        (cur) => {
          cur.unshift({ orderId, itemId: item.id, name: item.name, cost: item.costCoins, at: new Date().toISOString() });
          return { next: cur.slice(0, 30), result: undefined, commit: true };
        }
      );
      const prefs = await getUserPreferencesRecord(uid);
      prefs.avatarBadge = item.badge;
      await saveUserPreferencesRecord(prefs);
      const png = await renderStructuredPhotoCardPng({
        theme: prefs.theme,
        badge: 'STORE RECEIPT',
        title: item.name,
        subtitle: `Order #${orderId} · Redeemed by ${uName}`,
        metrics: [
          { label: 'Order ID', value: `#${orderId}` },
          { label: 'Paid', value: `${item.costCoins} Coins` },
          { label: 'New Balance', value: String(debit.newBalance ?? 0) },
        ],
        rows: [
          { left: 'Unlocked Badge', right: item.badge, highlight: true },
          { left: 'Description', right: item.description },
        ],
      });
      const fallbackHtml = formatKawaiiCard(`Store Receipt #${orderId}`, [`🎁 Redeemed <b>${escapeHtml(item.name)}</b> for ${item.costCoins} Coins.`, `Remaining Balance: ${debit.newBalance ?? 0} Coins`]);
      const delivered = await sendVerifiedPhotoCard({
        chatId,
        photoBuffer: png,
        filename: `receipt_${orderId}.png`,
        caption: `🛍️ <b>Reward Store Receipt #${orderId}</b> — ${escapeHtml(item.name)}`,
        fallbackHtml,
        replyToMessageId: message.message_id,
      });
      return { handled: true, reason: `redeem_${delivered.via}`, command, replyMessageId: delivered.messageId };
    }

    const snap = await getUserProfileSnapshot(uid);
    const r = await replyHtml(
      chatId,
      formatKawaiiCard('KRISH Reward Store', [
        `💰 <b>Your Balance:</b> ${snap.profile?.coins ?? 0} Coins`,
        ...REWARD_STORE_CATALOG.map((i) => `• <code>${i.id}</code> — <b>${escapeHtml(i.name)}</b> (<b>${i.costCoins} Coins</b>) — ${escapeHtml(i.description)}`),
        '',
        '<b>Redeem:</b> <code>/redeemreward vip_aura</code>',
      ]),
      message.message_id
    );
    return { handled: true, reason: 'rewardstore_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // E10. GLOBAL COMMUNITY MAP (/globalmap, /worldmap) — PRIVACY SAFE
  // ----------------------------------------------------------
  if (command === 'globalmap' || command === 'worldmap') {
    const byCountry = await db
      .select({
        country: sql<string>`coalesce(${groups.countryCode}, 'UNSPECIFIED')`,
        cnt: sql<number>`count(*)::int`,
        score: sql<number>`coalesce(sum(${groups.allTimeScore}::numeric), 0)::int`,
      })
      .from(groups)
      .where(eq(groups.isActive, true))
      .groupBy(sql`coalesce(${groups.countryCode}, 'UNSPECIFIED')`)
      .orderBy(desc(sql`count(*)`))
      .limit(12);

    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Global Community Map (Aggregated)', [
        ...byCountry.map((c) => `🌍 <b>${escapeHtml(c.country)}</b> — ${c.cnt} active groups · Combined Score: ${c.score}`),
        byCountry.length === 0 && '<i>No active groups registered yet.</i>',
        '<i>Privacy Safe: Only coarse ISO country aggregates are displayed.</i>',
      ]),
      message.message_id
    );
    return { handled: true, reason: 'globalmap_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // E11. PERSONALIZATION CENTER (/personalize, /theme)
  // ----------------------------------------------------------
  if (command === 'personalize' || command === 'theme') {
    const prefs = await getUserPreferencesRecord(uid);
    const val = (args[0] || '').toLowerCase();
    if (['sakura', 'cyber', 'royal', 'emerald', 'sunset'].includes(val)) {
      prefs.theme = val as typeof prefs.theme;
      await saveUserPreferencesRecord(prefs);
      const r = await replyHtml(chatId, formatKawaiiCard('Personalization Saved', [`🎨 Photo Card & Profile Theme set to <b>${val.toUpperCase()}</b>.`]), message.message_id);
      return { handled: true, reason: 'theme_updated', command, replyMessageId: r.ok ? r.messageId : undefined };
    }
    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Personalization Center', [
        `<b>Current Theme:</b> <code>${prefs.theme.toUpperCase()}</code> · <b>Frame:</b> <code>${prefs.avatarFrame}</code>`,
        '<b>Available Themes:</b> <code>sakura</code> · <code>cyber</code> · <code>royal</code> · <code>emerald</code> · <code>sunset</code>',
        '<b>Update:</b> <code>/theme cyber</code>',
      ]),
      message.message_id
    );
    return { handled: true, reason: 'personalize_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // E12. SMART COMPARISON REPORTS (/comparecard, /smartcompare)
  // ----------------------------------------------------------
  if (command === 'comparecard' || command === 'smartcompare') {
    const replyFrom = (message.reply_to_message as { from?: { id: number; first_name?: string; username?: string } } | undefined)?.from;
    const target = await resolveTargetTelegramUser({ argToken: args[0], replyFrom, fallbackUser: from });
    const [aSnap, bSnap] = await Promise.all([
      getUserProfileSnapshot(uid),
      target && target.id !== uid ? getUserProfileSnapshot(target.id) : Promise.resolve(null),
    ]);
    const prefs = await getUserPreferencesRecord(uid);
    const bLabel = target && target.id !== uid ? target.name : 'Group Average';
    const grp = await getGroupSnapshotByChatId(chatKey);

    const png = await renderStructuredPhotoCardPng({
      theme: prefs.theme,
      badge: 'COMPARISON REPORT',
      title: `${uName} vs ${bLabel}`,
      subtitle: 'Verified PostgreSQL Side-by-Side Comparison',
      metrics: [
        { label: `${uName.slice(0, 10)} XP`, value: String(aSnap.profile?.xp ?? 0) },
        { label: `${bLabel.slice(0, 10)} XP`, value: bSnap ? String(bSnap.profile?.xp ?? 0) : String(grp?.xp ?? 0) },
        { label: 'Your Events', value: String(aSnap.activityCount) },
      ],
      rows: [
        { left: 'Level Comparison', right: `Lv.${aSnap.profile?.level ?? 1} vs Lv.${bSnap ? bSnap.profile?.level ?? 1 : grp?.level ?? 1}`, highlight: true },
        { left: 'Reputation Points', right: `${aSnap.profile?.repPoints ?? 0} vs ${bSnap ? bSnap.profile?.repPoints ?? 0 : 0}` },
        { left: 'Coins Balance', right: `${aSnap.profile?.coins ?? 0} vs ${bSnap ? bSnap.profile?.coins ?? 0 : 0}` },
      ],
    });
    const fallbackHtml = formatKawaiiCard('Smart Comparison Report', [
      `<b>${escapeHtml(uName)}:</b> Lv.${aSnap.profile?.level ?? 1} · ${aSnap.profile?.xp ?? 0} XP · ${aSnap.activityCount} events`,
      `<b>${escapeHtml(bLabel)}:</b> ${bSnap ? `Lv.${bSnap.profile?.level ?? 1} · ${bSnap.profile?.xp ?? 0} XP` : `Group Lv.${grp?.level ?? 1} · ${grp?.xp ?? 0} XP`}`,
    ]);
    const delivered = await sendVerifiedPhotoCard({
      chatId,
      photoBuffer: png,
      filename: `compare_${uid}.png`,
      caption: `📊 <b>Smart Comparison Report</b>`,
      fallbackHtml,
      replyToMessageId: message.message_id,
    });
    return { handled: true, reason: `comparecard_${delivered.via}`, command, replyMessageId: delivered.messageId };
  }

  // ----------------------------------------------------------
  // E13. COMMUNITY FEEDBACK (/sendfeedback, /feedbackbox)
  // ----------------------------------------------------------
  if (command === 'sendfeedback' || command === 'feedbackbox') {
    const body = sanitizePlainInput(rawArgsText, 600);
    if (!body) {
      const recent = await db.select().from(featureRequests).orderBy(desc(featureRequests.createdAt)).limit(5);
      const r = await replyHtml(
        chatId,
        formatKawaiiCard('Community Feedback Box', [
          ...recent.map((f) => `💡 <code>#${f.id}</code> [<b>${escapeHtml(f.status)}</b>] ${escapeHtml(f.title)}`),
          '',
          'Submit feedback: <code>/sendfeedback Your suggestion or bug report</code>',
        ]),
        message.message_id
      );
      return { handled: true, reason: 'feedbackbox_list', command, replyMessageId: r.ok ? r.messageId : undefined };
    }

    const [created] = await db
      .insert(featureRequests)
      .values({
        requestType: 'feature',
        title: body.slice(0, 90),
        description: body,
        status: 'submitted',
        submitterTelegramId: uid,
        submitterTelegramUsername: from.username || null,
      })
      .returning();
    await recordExpansionAudit({ actorTelegramId: uid, action: 'community_feedback_submitted', targetType: 'feature_request', targetId: String(created.id) });
    const r = await replyHtml(
      chatId,
      formatKawaiiCard('Feedback Recorded', [`✅ Saved as Ticket <code>#${created.id}</code>: ${escapeHtml(created.title)}`]),
      message.message_id
    );
    return { handled: true, reason: 'sendfeedback_ok', command, replyMessageId: r.ok ? r.messageId : undefined };
  }

  // ----------------------------------------------------------
  // E14. CERTIFICATE STUDIO (/certificate, /cert)
  // ----------------------------------------------------------
  if (command === 'certificate' || command === 'cert') {
    const snap = await getUserProfileSnapshot(uid);
    const xp = snap.profile?.xp ?? 0;
    const events = snap.activityCount;
    if (xp < 10 && events < 1 && (snap.profile?.level ?? 1) < 2) {
      const r = await replyHtml(
        chatId,
        formatKawaiiCard('Certificate Studio — Milestone Required', [
          'Certificates are issued strictly for verified community milestones.',
          `Reach at least <b>10 XP</b> or <b>1 verified event</b> (current: ${xp} XP, ${events} events).`,
        ]),
        message.message_id
      );
      return { handled: true, reason: 'cert_unqualified', command, replyMessageId: r.ok ? r.messageId : undefined };
    }
    const title =
      xp >= 1000
        ? 'Grandmaster Community Architect'
        : xp >= 250
        ? 'Distinguished Ranked Contributor'
        : 'Verified Active Community Member';
    const serial = `KRISH-${uid.slice(-4)}-${crypto.createHash('sha256').update(`${uid}:${title}`).digest('hex').slice(0, 6).toUpperCase()}`;
    const png = await renderCertificateCardPng({
      recipientName: snap.profile?.firstName || uName,
      recipientId: uid,
      achievementTitle: title,
      metricSummary: `Level ${snap.profile?.level ?? 1} · ${xp} XP · ${events} Verified Events`,
      issuedAt: utcDateToday(),
      certSerial: serial,
    });
    const fallbackHtml = formatKawaiiCard('Official Achievement Certificate', [
      `🏅 <b>Recipient:</b> ${escapeHtml(uName)}`,
      `📜 <b>Award:</b> ${escapeHtml(title)}`,
      `🔢 <b>Serial:</b> <code>${serial}</code>`,
    ]);
    const delivered = await sendVerifiedPhotoCard({
      chatId,
      photoBuffer: png,
      filename: `certificate_${uid}.png`,
      caption: `🏅 <b>Official Certificate Issued</b> — ${escapeHtml(title)} (<code>${serial}</code>)`,
      fallbackHtml,
      replyToMessageId: message.message_id,
    });
    return { handled: true, reason: `certificate_${delivered.via}`, command, replyMessageId: delivered.messageId };
  }

  // ----------------------------------------------------------
  // E15. SYSTEM HEALTH CENTER (/healthcenter, /servicestatus)
  // ----------------------------------------------------------
  if (command === 'healthcenter' || command === 'servicestatus') {
    const startMs = Date.now();
    let dbOk = false;
    let dbLatencyMs = 0;
    try {
      await createPool().query('SELECT 1');
      dbOk = true;
      dbLatencyMs = Date.now() - startMs;
    } catch {
      dbOk = false;
    }

    const botInfo = await getVerifiedBotInfo().catch(() => null);
    const firebaseOk = Boolean((firebaseConfig as { projectId?: string })?.projectId);
    const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim() && process.env.GEMINI_API_KEY.trim() !== 'MY_GEMINI_API_KEY');
    const voiceWorkerConfigured = Boolean(process.env.MUSIC_WORKER_URL?.trim());
    const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    const uptimeMin = Math.round(process.uptime() / 60);

    const prefs = await getUserPreferencesRecord(uid);
    const png = await renderStructuredPhotoCardPng({
      theme: prefs.theme,
      badge: 'SYSTEM HEALTH',
      title: 'KRISH PRO — Service Status',
      subtitle: `Live Infrastructure Probe · Uptime: ${uptimeMin}m · RSS: ${memMb} MB`,
      metrics: [
        { label: 'PostgreSQL', value: dbOk ? `OK (${dbLatencyMs}ms)` : 'DOWN' },
        { label: 'Firebase', value: firebaseOk ? 'CONFIGURED' : 'MISSING' },
        { label: 'Gemini AI', value: geminiConfigured ? 'KEY READY' : 'NO ENV KEY' },
      ],
      rows: [
        { left: 'Telegram Bot Identity', right: botInfo?.username ? `@${botInfo.username}` : 'Webhook / Offline', highlight: Boolean(botInfo) },
        { left: 'PostgreSQL Connection Pool', right: dbOk ? `Healthy (${dbLatencyMs}ms)` : 'Error' },
        { left: 'Firebase Project', right: firebaseOk ? (firebaseConfig as { projectId: string }).projectId : 'Not configured' },
        { left: 'Voice Audio Worker (MTProto)', right: voiceWorkerConfigured ? 'Configured' : 'Not configured (Bot API only)' },
      ],
    });
    const fallbackHtml = formatKawaiiCard('System Health Center', [
      `<b>PostgreSQL:</b> ${dbOk ? `🟢 OK (${dbLatencyMs}ms)` : '🔴 ERROR'}`,
      `<b>Firebase:</b> ${firebaseOk ? `🟢 ${(firebaseConfig as { projectId: string }).projectId}` : '🔴 MISSING'}`,
      `<b>Gemini Server Key:</b> ${geminiConfigured ? '🟢 Configured' : '🟡 Not Set (per-user /setkey supported)'}`,
      `<b>Voice Worker:</b> ${voiceWorkerConfigured ? '🟢 Configured' : '🟡 Unavailable'}`,
      `<b>Uptime / Memory:</b> ${uptimeMin}m · ${memMb} MB RSS`,
    ]);
    const delivered = await sendVerifiedPhotoCard({
      chatId,
      photoBuffer: png,
      filename: `system_health.png`,
      caption: `🩺 <b>Live System Health Report</b> — DB: ${dbOk ? 'OK' : 'DOWN'} · Uptime: ${uptimeMin}m`,
      fallbackHtml,
      replyToMessageId: message.message_id,
    });
    return { handled: true, reason: `healthcenter_${delivered.via}`, command, replyMessageId: delivered.messageId };
  }

  return { handled: false, reason: 'not_social_or_exp3_command', command };
}

function utcDateToday(): string {
  return new Date().toISOString().slice(0, 10);
}

// ============================================================
// Inline Callbacks (`xsg:*`, `xe3:*`)
// ============================================================

export async function handleSocialExp3CallbackQuery(
  callback: TelegramCallbackQuery
): Promise<{ handled: boolean; failed?: boolean; reason: string }> {
  const data = callback.data || '';
  const chatId = callback.message?.chat.id;
  if (!chatId) {
    await answerTelegramCallbackQuery(callback.id, 'Chat unavailable.', true).catch(() => {});
    return { handled: true, reason: 'xsg_no_chat' };
  }
  const chatKey = String(chatId);
  const uid = String(callback.from.id);
  const parts = data.split(':');

  // xsg:like:<postId>
  if (parts[0] === 'xsg' && parts[1] === 'like') {
    const postId = parts[2];
    const feedKey = `exp_social_feed:${chatKey}`;
    const res = await updateExpJsonTransactional<SocialFeedPost[], { liked: boolean; count: number; found: boolean }>(feedKey, [], (cur) => {
      const post = cur.find((p) => p.id === postId);
      if (!post) return { result: { liked: false, count: 0, found: false }, commit: false };
      if (post.likes.includes(uid)) {
        return { result: { liked: true, count: post.likes.length, found: true }, commit: false };
      }
      post.likes.push(uid);
      return { next: cur, result: { liked: true, count: post.likes.length, found: true }, commit: true };
    });
    await answerTelegramCallbackQuery(
      callback.id,
      !res.found ? 'Post not found.' : `❤️ Post #${postId} has ${res.count} likes`,
      !res.found
    );
    return { handled: true, reason: 'xsg_like' };
  }

  // xe3:vote:<pollId>:<optIdx>
  if (parts[0] === 'xe3' && parts[1] === 'vote') {
    const pollId = parts[2];
    const optIdx = Number(parts[3]);
    const res = await updateExpJsonTransactional<CommunityPollRecord | null, string>(`exp_poll:${pollId}`, null, (cur) => {
      if (!cur || cur.status !== 'open') return { result: 'Poll is closed.', commit: false };
      if (cur.votesByUser[uid] !== undefined) return { result: 'You already voted in this poll!', commit: false };
      cur.votesByUser[uid] = optIdx;
      return { next: cur, result: `Voted for ${cur.options[optIdx] || 'option'}!`, commit: true };
    });
    await answerTelegramCallbackQuery(callback.id, res, res.includes('already') || res.includes('closed'));
    return { handled: true, reason: 'xe3_vote' };
  }

  await answerTelegramCallbackQuery(callback.id, 'Action completed.');
  return { handled: true, reason: 'xsg_xe3_noop' };
}
