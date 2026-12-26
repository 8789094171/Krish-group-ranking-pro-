/**
 * KRISH GROUP RANKING PRO — Extra Active Commands Engine (47 Active Commands)
 *
 * Activates:
 * - Profile & Ranking Live Shortcuts: /myprofile, /rankcard, /leaderboardtoday, /topactive
 * - Interactive Party & Social Games: /roll, /spin, /tod, /truthordare, /wouldyourather, /wyr, /neverhaveiever, /nhie, /compat
 * - Live Anime Reaction GIFs (otakugifs.xyz): /kiss, /cuddle, /dance, /cry, /wink, /bite, /poke, /highfive, /wave, /blush, /smug, /baka, /huggif, /patgif
 * - Knowledge, Facts & Motivation: /funfact, /animequote, /motivate, /affirmation, /pickup, /pickupline
 * - Real Utilities & Live FX Converter: /password, /uuid, /currency, /morse, /binary, /reverse, /mock, /clap, /countdown
 * - Community Entertainment Meters: /iq, /simp, /cute, /chad, /respect
 *
 * Uses strict Blockquote Front Style, HTML escaping, DB-backed telemetry, and working xact:* callbacks.
 */

import crypto from 'crypto';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  dailyScores,
  groups,
  groupUserStats,
  tgUserProfiles,
} from '../db/schema.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { formatBotCard } from './bot-reply-formatter.ts';
import type {
  BroadcastCommandMessage as TelegramMessage,
  TelegramCallbackQuery,
} from './broadcast-commands.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  sendTelegramAnimation,
  sendTelegramMessage,
} from './telegram.ts';

export const EXTRA_ACTIVE_COMMAND_NAMES = new Set<string>([
  // Profile & Ranking Shortcuts (4)
  'myprofile',
  'rankcard',
  'leaderboardtoday',
  'topactive',
  // Interactive Party & Social Games (9)
  'roll',
  'spin',
  'tod',
  'truthordare',
  'wouldyourather',
  'wyr',
  'neverhaveiever',
  'nhie',
  'compat',
  // Anime Reaction GIFs (14)
  'kiss',
  'cuddle',
  'dance',
  'cry',
  'wink',
  'bite',
  'poke',
  'highfive',
  'wave',
  'blush',
  'smug',
  'baka',
  'huggif',
  'patgif',
  // Daily Knowledge, Facts & Quotes (6)
  'funfact',
  'animequote',
  'motivate',
  'affirmation',
  'pickup',
  'pickupline',
  // Real Utilities & Converters (9)
  'password',
  'uuid',
  'currency',
  'morse',
  'binary',
  'reverse',
  'mock',
  'clap',
  'countdown',
  // Entertainment Meters (5)
  'iq',
  'simp',
  'cute',
  'chad',
  'respect',
]);

const TRUTH_PROMPTS: readonly string[] = [
  'What is the most embarrassing message you ever sent in the wrong group chat?',
  'Who in this group makes you laugh the fastest?',
  'What is one goal you are secretly working hard on right now?',
  'What song do you listen to on repeat when nobody is watching?',
  'If you could change one rule in this group for a day, what would it be?',
  'What is the weirdest food combination you genuinely enjoy?',
  'Who was your first celebrity or anime crush?',
  'What habit do you wish you could quit immediately?',
  'What was the best compliment anyone gave you this year?',
  'What app on your phone has the highest screen time right now?',
  'What is a skill you pretend to be better at than you really are?',
  'Who here would you trust most as your zombie-apocalypse teammate?',
];

const DARE_PROMPTS: readonly string[] = [
  'Send a voice-style enthusiasm hype message praising the last person who spoke!',
  'Type your next 3 messages in this chat using ONLY emojis or ALL CAPS.',
  'Challenge someone in chat with /duel or /rps right now!',
  'Share your favorite motivational quote or anime dialogue with the group.',
  'Tag a friend in this group and give them one genuine compliment.',
  'Send your battery percentage right now with zero context.',
  'Change your chat vibe: send 5 creative clap/hype words using /clap!',
  'Write a 1-line poem about coffee or late-night coding.',
  'Pick two members and test their bond with /compat!',
  'Greet the whole group like a cheerful anime protagonist!',
];

const WYR_PROMPTS: ReadonlyArray<{ a: string; b: string }> = [
  { a: 'Have unlimited mobile data everywhere forever', b: 'Never wait in any queue again' },
  { a: 'Only speak in movie quotes for a day', b: 'Only communicate in stickers & GIFs for a day' },
  { a: 'Wake up speaking 5 languages fluently', b: 'Master any musical instrument overnight' },
  { a: 'Always know when someone is lying', b: 'Always get away with small harmless pranks' },
  { a: 'Live in your favorite anime world', b: 'Travel to any real country free for life' },
  { a: 'Never feel tired again', b: 'Eat anything without gaining weight' },
  { a: 'Have a rewind-10-seconds button in real life', b: 'Have a pause-time-for-5-minutes button' },
  { a: 'Read minds for 1 hour a day', b: 'Be invisible for 1 hour a day' },
];

const NHIE_PROMPTS: readonly string[] = [
  'Never have I ever accidentally sent a screenshot to the exact person it was about.',
  'Never have I ever stayed up until 4 AM scrolling when I promised to sleep early.',
  'Never have I ever pretended my internet disconnected to leave a boring call.',
  'Never have I ever laughed at a serious moment just because someone else made eye contact.',
  'Never have I ever texted "on my way" while still in bed.',
  'Never have I ever binged an entire anime season in a single weekend.',
  'Never have I ever searched my own username or name online.',
  'Never have I ever forgotten what I walked into a room to get.',
];

const ANIME_QUOTES: ReadonlyArray<{ quote: string; character: string; anime: string }> = [
  {
    quote: 'Hard work is worthless for those that don’t believe in themselves.',
    character: 'Naruto Uzumaki',
    anime: 'Naruto',
  },
  {
    quote: 'Power comes in response to a need, not a desire. You have to create that need.',
    character: 'Goku',
    anime: 'Dragon Ball Z',
  },
  {
    quote: 'If you don’t take risks, you can’t create a future.',
    character: 'Monkey D. Luffy',
    anime: 'One Piece',
  },
  {
    quote: 'Whatever you lose, you’ll find it again. But what you throw away you’ll never get back.',
    character: 'Kenshin Himura',
    anime: 'Rurouni Kenshin',
  },
  {
    quote: 'The world isn’t perfect. But it’s there for us, doing the best it can.',
    character: 'Roy Mustang',
    anime: 'Fullmetal Alchemist: Brotherhood',
  },
  {
    quote: 'It’s not the face that makes someone a monster, it’s the choices they make with their lives.',
    character: 'Naruto Uzumaki',
    anime: 'Naruto Shippuden',
  },
  {
    quote: 'Push through the pain. Giving up hurts more.',
    character: 'Vegeta',
    anime: 'Dragon Ball Super',
  },
  {
    quote: 'Knowledge is never wasted; every spark illuminates a darker path later.',
    character: 'Senku Ishigami',
    anime: 'Dr. Stone',
  },
  {
    quote: 'Even if we forget the faces of our friends, we will never forget the bonds carved into our souls.',
    character: 'Otonashi',
    anime: 'Angel Beats!',
  },
  {
    quote: 'The only ones who should kill are those who are prepared to be killed.',
    character: 'Lelouch Lamperouge',
    anime: 'Code Geass',
  },
];

const MOTIVATIONS: readonly string[] = [
  'Small consistent steps beat sporadic giant leaps. Keep building your streak!',
  'Your future self is cheering for the discipline you show today.',
  'Progress doesn’t have to be loud to be real — keep showing up.',
  'Every expert was once a beginner who refused to quit after day one.',
  'Focus on what you can control right now; momentum handles the rest.',
  'Great communities are built one helpful message and one kind act at a time.',
];

const AFFIRMATIONS: readonly string[] = [
  'I am calm, focused, and capable of handling today’s challenges with clarity.',
  'My creativity and effort add genuine value to the people around me.',
  'I learn faster with every problem I solve and stay resilient under pressure.',
  'I deserve peace, growth, and loyal friendships that uplift me.',
  'Today brings fresh opportunities, and I am ready to make them count.',
];

const PICKUP_LINES: readonly string[] = [
  'Are you made of copper and tellurium? Because you’re Cu-Te.',
  'Are you a Wi-Fi signal? Because I’m feeling a super strong connection right now.',
  'Do you have a map? Because I just got completely lost in your vibe.',
  'If kindness were XP, you’d already be Level 999 on the leaderboard.',
  'Even without Telegram Stars, you shine brighter than everyone in this chat.',
  'Are you a keyboard? Because you’re definitely my type.',
];

const MORSE_TABLE: Record<string, string> = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.',
  G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..',
  M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.',
  S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-',
  Y: '-.--', Z: '--..',
  '0': '-----', '1': '.----', '2': '..---', '3': '...--', '4': '....-',
  '5': '.....', '6': '-....', '7': '--...', '8': '---..', '9': '----.',
  '.': '.-.-.-', ',': '--..--', '?': '..--..', '!': '-.-.--', '/': '-..-.',
};
const MORSE_REVERSE: Record<string, string> = Object.fromEntries(
  Object.entries(MORSE_TABLE).map(([k, v]) => [v, k])
);

const REACTION_COMMAND_META: Record<
  string,
  { reaction: string; verb: string; solo: string; emoji: string }
> = {
  kiss: { reaction: 'kiss', verb: 'sent a sweet kiss to', solo: 'sent a flying kiss to everyone!', emoji: '💋' },
  cuddle: { reaction: 'cuddle', verb: 'cuddled up warmly with', solo: 'is looking for a cozy cuddle!', emoji: '🫂' },
  dance: { reaction: 'dance', verb: 'started dancing with', solo: 'is busting out happy dance moves!', emoji: '💃' },
  cry: { reaction: 'cry', verb: 'cried dramatically next to', solo: 'needs tissues right now…', emoji: '😭' },
  wink: { reaction: 'wink', verb: 'winked playfully at', solo: 'sent a sparkling wink!', emoji: '😉' },
  bite: { reaction: 'bite', verb: 'playfully nom-bit', solo: 'is feeling feisty!', emoji: '😼' },
  poke: { reaction: 'poke', verb: 'poked', solo: 'is poking around the chat!', emoji: '👉' },
  highfive: { reaction: 'brofist', verb: 'gave an epic high-five to', solo: 'is waiting for a high-five!', emoji: '🙌' },
  wave: { reaction: 'wave', verb: 'waved hello to', solo: 'waved happily to the chat!', emoji: '👋' },
  blush: { reaction: 'blush', verb: 'blushed because of', solo: 'is blushing super hard!', emoji: '😳' },
  smug: { reaction: 'smug', verb: 'gave a smug look to', solo: 'has maximum smug energy!', emoji: '😏' },
  baka: { reaction: 'angrystare', verb: 'called', solo: 'shouted BAKA! at the chat!', emoji: '💢' },
  huggif: { reaction: 'hug', verb: 'gave a giant hug to', solo: 'sent warm hugs to everyone!', emoji: '🤗' },
  patgif: { reaction: 'pat', verb: 'gave gentle headpats to', solo: 'wants gentle headpats!', emoji: '🥰' },
};

// Bounded ephemeral stores for interactive group polls/votes
const wyrVotes = new Map<string, { a: Set<string>; b: Set<string>; prompt: { a: string; b: string }; ts: number }>();
const nhieVotes = new Map<string, { have: Set<string>; never: Set<string>; prompt: string; ts: number }>();
const respectCounts = new Map<string, { voters: Set<string>; targetLabel: string; ts: number }>();

function pruneVoteStores() {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const [k, v] of wyrVotes) if (v.ts < cutoff) wyrVotes.delete(k);
  for (const [k, v] of nhieVotes) if (v.ts < cutoff) nhieVotes.delete(k);
  for (const [k, v] of respectCounts) if (v.ts < cutoff) respectCounts.delete(k);
}

function deterministicPercent(seed: string): number {
  const digest = crypto.createHash('sha256').update(seed).digest();
  return (digest[0] * 256 + digest[1]) % 101;
}

function extractMentionOrTarget(
  message: TelegramMessage,
  rawArgsText: string
): { label: string; seedKey: string; hasTarget: boolean } {
  const replyFrom = message.reply_to_message?.from;
  const trimmed = rawArgsText.trim();
  if (trimmed) {
    const clean = trimmed.replace(/\s+/g, ' ').slice(0, 64);
    return {
      label: clean,
      seedKey: clean.toLowerCase().replace(/^@/, ''),
      hasTarget: true,
    };
  }
  if (replyFrom) {
    const name = replyFrom.username
      ? `@${replyFrom.username}`
      : [replyFrom.first_name, replyFrom.last_name].filter(Boolean).join(' ') || `User ${replyFrom.id}`;
    return {
      label: name,
      seedKey: String(replyFrom.id),
      hasTarget: true,
    };
  }
  const from = message.from;
  const selfName = from?.username
    ? `@${from.username}`
    : [from?.first_name, from?.last_name].filter(Boolean).join(' ') || 'Member';
  return {
    label: selfName,
    seedKey: String(from?.id || '0'),
    hasTarget: false,
  };
}

function formatMeterBar(pct: number): string {
  const filled = Math.max(0, Math.min(10, Math.round(pct / 10)));
  return '█'.repeat(filled) + '░'.repeat(10 - filled);
}

export async function handleExtraActiveCommand(params: {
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
  if (!EXTRA_ACTIVE_COMMAND_NAMES.has(cmd)) {
    return { handled: false, command: cmd, reason: 'not_extra_active_command' };
  }

  const chat = params.message.chat;
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const replyTo = isGroup ? params.message.message_id : undefined;
  const from = params.message.from;
  const senderId = String(from?.id || chat.id);
  const senderName =
    from?.username
      ? `@${from.username}`
      : [from?.first_name, from?.last_name].filter(Boolean).join(' ') || 'Member';

  const sendCard = async (
    text: string,
    replyMarkup?: Record<string, unknown>,
    reason = `extra_cmd:${cmd}`
  ) => {
    const sent = await sendTelegramMessage({
      chatId: chat.id,
      parseMode: 'HTML',
      replyToMessageId: replyTo,
      text,
      replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      command: cmd,
      reason: sent.ok ? reason : `extra_send_failed:${sent.error}`,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  };

  try {
    // --------------------------------------------------------
    // 1. PROFILE & RANKING LIVE SHORTCUTS (DB-BACKED)
    // --------------------------------------------------------
    if (cmd === 'myprofile' || cmd === 'rankcard') {
      const targetUserId = String(params.message.reply_to_message?.from?.id || senderId);
      const targetObj = params.message.reply_to_message?.from || from;
      const targetDisplay = targetObj?.username
        ? `@${targetObj.username}`
        : [targetObj?.first_name, targetObj?.last_name].filter(Boolean).join(' ') || `User ${targetUserId}`;

      const [profileRows, aggRows] = await Promise.all([
        db
          .select()
          .from(tgUserProfiles)
          .where(eq(tgUserProfiles.telegramUserId, targetUserId))
          .limit(1),
        db
          .select({
            totalMessages: sql<number>`COALESCE(SUM(${groupUserStats.messagesCount}), 0)::int`,
            totalPoints: sql<number>`COALESCE(SUM(${groupUserStats.rankingPoints}), 0)::int`,
            gamesWon: sql<number>`COALESCE(SUM(${groupUserStats.gamesWon}), 0)::int`,
            groupCount: sql<number>`COUNT(DISTINCT ${groupUserStats.groupId})::int`,
          })
          .from(groupUserStats)
          .where(eq(groupUserStats.telegramUserId, targetUserId)),
      ]);

      const prof = profileRows[0];
      const agg = aggRows[0];
      const xp = prof?.xp ?? 0;
      const level = prof?.level ?? Math.max(1, Math.floor(xp / 250) + 1);
      const coins = prof?.coins ?? 0;
      const totalMsgs = agg?.totalMessages ?? 0;
      const rankPts = agg?.totalPoints ?? 0;

      const card = formatBotCard({
        theme: 'ranking',
        title: cmd === 'rankcard' ? 'LIVE MEMBER RANK CARD' : 'MY KRISH PROFILE',
        statusBadge: `LV.${level}`,
        lines: [
          `Member: <b>${escapeHtml(targetDisplay)}</b> (<code>${escapeHtml(targetUserId)}</code>)`,
          `Level: <b>${level}</b> · Total XP: <b>${xp.toLocaleString()}</b>`,
          `Wallet Balance: <b>${coins.toLocaleString()} Coins</b> · Streak: <b>${prof?.streakDays ?? 0}d</b>`,
          `Tracked Messages: <b>${totalMsgs.toLocaleString()}</b> · Ranking Points: <b>${rankPts.toLocaleString()}</b>`,
          `Games Won: <b>${agg?.gamesWon ?? 0}</b> · Active Groups: <b>${agg?.groupCount ?? 0}</b>`,
          ...(prof?.bio ? [`Bio: <i>${escapeHtml(prof.bio)}</i>`] : []),
        ],
        footer: 'Use /userinfo or /leaderboard for full web & photo report analytics',
      });

      return await sendCard(card, {
        inline_keyboard: [
          [
            { text: '🏆 Leaderboards', callback_data: 'lb:period:all_time' },
            { text: '👤 Profile Card', callback_data: 'kui:profile' },
          ],
          [{ text: '🏠 Main Menu', callback_data: 'home:main' }],
        ],
      });
    }

    if (cmd === 'leaderboardtoday' || cmd === 'topactive') {
      const todayKey = new Date().toISOString().slice(0, 10);
      if (cmd === 'leaderboardtoday') {
        const rows = await db
          .select({
            title: groups.title,
            username: groups.username,
            messages: dailyScores.messageCount,
            participants: dailyScores.activeParticipants,
            score: dailyScores.totalScore,
          })
          .from(dailyScores)
          .innerJoin(groups, eq(groups.id, dailyScores.groupId))
          .where(and(eq(dailyScores.scoreDate, todayKey), eq(groups.isActive, true)))
          .orderBy(desc(dailyScores.totalScore), desc(dailyScores.messageCount))
          .limit(10);

        const lines =
          rows.length > 0
            ? rows.map(
                (r, idx) =>
                  `<b>#${idx + 1} ${escapeHtml(r.title)}</b>${r.username ? ` (@${escapeHtml(r.username)})` : ''} — <b>${r.messages.toLocaleString()}</b> msgs · <b>${r.participants}</b> active · <code>${Number(r.score || 0).toFixed(1)} pts</code>`
              )
            : [`No group activity recorded yet for UTC date <code>${todayKey}</code>.`];

        return await sendCard(
          formatBotCard({
            theme: 'ranking',
            title: `TODAY'S TOP GROUPS (${todayKey})`,
            statusBadge: `${rows.length} RANKED`,
            lines,
            footer: 'Live PostgreSQL UTC daily leaderboard',
          }),
          {
            inline_keyboard: [
              [
                { text: '📊 Full Rankings', callback_data: 'lb:period:daily' },
                { text: '🏠 Main Menu', callback_data: 'home:main' },
              ],
            ],
          }
        );
      }

      // /topactive (Most active members in group or globally)
      const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      let chatGroupId: number | null = null;
      if (isGroup) {
        const [grp] = await db
          .select({ id: groups.id })
          .from(groups)
          .where(eq(groups.telegramChatId, String(chat.id)))
          .limit(1);
        chatGroupId = grp?.id ?? null;
      }

      const activeMembers = await db
        .select({
          userId: groupUserStats.telegramUserId,
          messages: sql<number>`SUM(${groupUserStats.messagesCount})::int`,
          points: sql<number>`SUM(${groupUserStats.rankingPoints})::int`,
        })
        .from(groupUserStats)
        .where(
          chatGroupId
            ? and(eq(groupUserStats.groupId, chatGroupId), gte(groupUserStats.lastActiveAt, since7d))
            : gte(groupUserStats.lastActiveAt, since7d)
        )
        .groupBy(groupUserStats.telegramUserId)
        .orderBy(desc(sql`SUM(${groupUserStats.messagesCount})`))
        .limit(10);

      const lines =
        activeMembers.length > 0
          ? activeMembers.map(
              (m, i) =>
                `<b>#${i + 1}</b> <code>${escapeHtml(m.userId)}</code> — <b>${m.messages.toLocaleString()}</b> msgs · <b>${m.points.toLocaleString()}</b> pts`
            )
          : ['No recent 7-day member activity recorded yet.'];

      return await sendCard(
        formatBotCard({
          theme: 'ranking',
          title: chatGroupId ? 'TOP ACTIVE GROUP MEMBERS (7D)' : 'TOP ACTIVE GLOBAL MEMBERS (7D)',
          statusBadge: `${activeMembers.length} MEMBERS`,
          lines,
        })
      );
    }

    // --------------------------------------------------------
    // 2. INTERACTIVE PARTY & SOCIAL GAMES
    // --------------------------------------------------------
    if (cmd === 'roll') {
      const arg = (params.args[0] || 'd6').trim().toLowerCase();
      const ndm = arg.match(/^(\d+)d(\d+)$/);
      const single = arg.match(/^d?(\d+)$/);
      let count = 1;
      let sides = 6;
      if (ndm) {
        count = Math.max(1, Math.min(20, Number(ndm[1])));
        sides = Math.max(2, Math.min(1000, Number(ndm[2])));
      } else if (single) {
        sides = Math.max(2, Math.min(1000, Number(single[1])));
      }
      const rolls = Array.from({ length: count }, () => crypto.randomInt(1, sides + 1));
      const sum = rolls.reduce((a, b) => a + b, 0);
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: `DICE ROLL (${count}d${sides})`,
          statusBadge: `TOTAL: ${sum}`,
          lines: [
            `Player: <b>${escapeHtml(senderName)}</b>`,
            `Rolled: <code>${rolls.join(', ')}</code>`,
            `Sum: <b>${sum.toLocaleString()}</b> (Range: ${count}–${count * sides})`,
          ],
        })
      );
    }

    if (cmd === 'spin') {
      const raw = params.rawArgsText.trim();
      const options = raw
        .split(/[,|\n]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 25);
      if (options.length < 2) {
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: 'SPIN THE WHEEL',
            statusBadge: 'USAGE',
            lines: [
              'Provide 2 or more choices separated by commas or `|`!',
              'Example: <code>/spin Pizza, Tacos, Ramen, Sushi</code>',
            ],
          })
        );
      }
      const winner = options[crypto.randomInt(0, options.length)];
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: 'WHEEL SPIN RESULT',
          statusBadge: 'WINNER',
          lines: [
            `Spin by: <b>${escapeHtml(senderName)}</b>`,
            `Options (${options.length}): <i>${escapeHtml(options.join(' · '))}</i>`,
            `🎯 Selected: <b>${escapeHtml(winner)}</b>`,
          ],
        })
      );
    }

    if (cmd === 'tod' || cmd === 'truthordare') {
      const modeArg = (params.args[0] || '').toLowerCase();
      const mode: 'TRUTH' | 'DARE' =
        modeArg === 'truth' || modeArg === 't'
          ? 'TRUTH'
          : modeArg === 'dare' || modeArg === 'd'
            ? 'DARE'
            : crypto.randomInt(0, 2) === 0
              ? 'TRUTH'
              : 'DARE';
      const prompt =
        mode === 'TRUTH'
          ? TRUTH_PROMPTS[crypto.randomInt(0, TRUTH_PROMPTS.length)]
          : DARE_PROMPTS[crypto.randomInt(0, DARE_PROMPTS.length)];

      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: `TRUTH OR DARE · ${mode}`,
          statusBadge: mode,
          lines: [
            `Challenger: <b>${escapeHtml(senderName)}</b>`,
            `${mode === 'TRUTH' ? '🔥' : '⚡'} <b>${escapeHtml(prompt)}</b>`,
          ],
          footer: 'Tap a button below for the next challenge!',
        }),
        {
          inline_keyboard: [
            [
              { text: '🔥 Next Truth', callback_data: 'xact:tod:truth' },
              { text: '⚡ Next Dare', callback_data: 'xact:tod:dare' },
              { text: '🔀 Random', callback_data: 'xact:tod:rand' },
            ],
          ],
        }
      );
    }

    if (cmd === 'wouldyourather' || cmd === 'wyr') {
      pruneVoteStores();
      const pick = WYR_PROMPTS[crypto.randomInt(0, WYR_PROMPTS.length)];
      const id = crypto.randomBytes(4).toString('hex');
      wyrVotes.set(id, { a: new Set(), b: new Set(), prompt: pick, ts: Date.now() });
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: 'WOULD YOU RATHER?',
          statusBadge: 'LIVE VOTE',
          lines: [
            `🅰️ <b>${escapeHtml(pick.a)}</b>`,
            `🅱️ <b>${escapeHtml(pick.b)}</b>`,
            'Votes: <b>0</b> A · <b>0</b> B',
          ],
        }),
        {
          inline_keyboard: [
            [
              { text: '🅰️ Option A (0)', callback_data: `xact:wyr:a:${id}` },
              { text: '🅱️ Option B (0)', callback_data: `xact:wyr:b:${id}` },
            ],
          ],
        }
      );
    }

    if (cmd === 'neverhaveiever' || cmd === 'nhie') {
      pruneVoteStores();
      const prompt = NHIE_PROMPTS[crypto.randomInt(0, NHIE_PROMPTS.length)];
      const id = crypto.randomBytes(4).toString('hex');
      nhieVotes.set(id, { have: new Set(), never: new Set(), prompt, ts: Date.now() });
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: 'NEVER HAVE I EVER',
          statusBadge: 'GROUP POLL',
          lines: [
            `🎭 <b>${escapeHtml(prompt)}</b>`,
            '🙋 I Have: <b>0</b> · 🙅 Never: <b>0</b>',
          ],
        }),
        {
          inline_keyboard: [
            [
              { text: '🙋 I Have (0)', callback_data: `xact:nhie:have:${id}` },
              { text: '🙅 Never (0)', callback_data: `xact:nhie:never:${id}` },
            ],
          ],
        }
      );
    }

    if (cmd === 'compat') {
      const target1 = params.args[0] || senderName;
      const target2 = params.args[1] || extractMentionOrTarget(params.message, '').label;
      if (!params.args[0] && !params.message.reply_to_message) {
        return await sendCard(
          formatBotCard({
            theme: 'games',
            title: 'COMPATIBILITY CHECK',
            statusBadge: 'USAGE',
            lines: [
              'Reply to someone with <code>/compat</code> or pass two names:',
              'Example: <code>/compat @alice @bob</code>',
            ],
          })
        );
      }
      const pair = [target1.toLowerCase(), target2.toLowerCase()].sort().join('::');
      const score = deterministicPercent(`compat:${pair}`);
      const tier =
        score >= 85
          ? '💖 Unstoppable Soulmates'
          : score >= 65
            ? '✨ Strong Dynamic Duo'
            : score >= 40
              ? '🤝 Friendly Allies'
              : '⚡ Chaotic Frenemies';
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: 'MEMBER COMPATIBILITY',
          statusBadge: `${score}%`,
          lines: [
            `Pair: <b>${escapeHtml(target1)}</b> × <b>${escapeHtml(target2)}</b>`,
            `Score: <b>${score}%</b> <code>[${formatMeterBar(score)}]</code>`,
            `Verdict: <b>${tier}</b>`,
          ],
        })
      );
    }

    // --------------------------------------------------------
    // 3. LIVE ANIME REACTION GIFs (14 COMMANDS via otakugifs.xyz)
    // --------------------------------------------------------
    const meta = REACTION_COMMAND_META[cmd];
    if (meta) {
      const target = extractMentionOrTarget(params.message, params.rawArgsText);
      const actionLine = target.hasTarget
        ? `${meta.emoji} <b>${escapeHtml(senderName)}</b> ${meta.verb} <b>${escapeHtml(target.label)}</b>!`
        : `${meta.emoji} <b>${escapeHtml(senderName)}</b> ${meta.solo}`;

      let gifUrl: string | null = null;
      try {
        const resp = await fetch(
          `https://api.otakugifs.xyz/gif?reaction=${encodeURIComponent(meta.reaction)}`,
          { signal: AbortSignal.timeout(6500) }
        );
        if (resp.ok) {
          const j = (await resp.json()) as { url?: string };
          if (j?.url) gifUrl = j.url;
        }
      } catch {
        // Fallback to Blockquote text below
      }

      if (gifUrl) {
        const captionHtml = formatBotCard({
          theme: 'games',
          title: `REACTION · ${cmd.toUpperCase()}`,
          statusBadge: meta.reaction.toUpperCase(),
          lines: [actionLine],
        });
        const animRes = await sendTelegramAnimation({
          chatId: chat.id,
          animationUrlOrFileId: gifUrl,
          caption: captionHtml.slice(0, 950),
          parseMode: 'HTML',
          replyToMessageId: replyTo,
        });
        if (animRes.ok) {
          return {
            handled: true,
            command: cmd,
            reason: `extra_reaction_gif:${cmd}`,
            replyMessageId: animRes.messageId || undefined,
          };
        }
      }

      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: `REACTION · ${cmd.toUpperCase()}`,
          statusBadge: 'ANIME REACTION',
          lines: [
            actionLine,
            ...(gifUrl ? [`GIF Preview: <a href="${escapeHtml(gifUrl)}">Open Animation</a>`] : []),
          ],
        })
      );
    }

    // --------------------------------------------------------
    // 4. KNOWLEDGE, QUOTES & MOTIVATION
    // --------------------------------------------------------
    if (cmd === 'funfact') {
      let factText: string | null = null;
      let sourceLabel = 'Live Facts Feed';
      try {
        const resp = await fetch('https://uselessfacts.jsph.pl/api/v2/facts/random?language=en', {
          signal: AbortSignal.timeout(6000),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { text?: string };
          if (data?.text) factText = data.text;
        }
      } catch {
        // Graceful fallback
      }
      if (!factText) {
        return await sendCard(
          formatBotCard({
            theme: 'error',
            title: 'Fun Fact Service Busy',
            lines: ['Unable to fetch a live fun fact right now. Please try <code>/funfact</code> again shortly.'],
          })
        );
      }
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: 'RANDOM FUN FACT',
          statusBadge: sourceLabel,
          lines: [`💡 ${escapeHtml(factText)}`],
        })
      );
    }

    if (cmd === 'animequote') {
      const q = ANIME_QUOTES[crypto.randomInt(0, ANIME_QUOTES.length)];
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: 'ANIME QUOTE',
          statusBadge: q.anime,
          lines: [
            `❝ <i>${escapeHtml(q.quote)}</i> ❞`,
            `— <b>${escapeHtml(q.character)}</b> (<i>${escapeHtml(q.anime)}</i>)`,
          ],
        })
      );
    }

    if (cmd === 'motivate') {
      const m = MOTIVATIONS[crypto.randomInt(0, MOTIVATIONS.length)];
      return await sendCard(
        formatBotCard({
          theme: 'stars',
          title: 'DAILY MOTIVATION',
          statusBadge: 'BOOST',
          lines: [`✨ <b>${escapeHtml(m)}</b>`, `Keep going, <b>${escapeHtml(senderName)}</b>!`],
        })
      );
    }

    if (cmd === 'affirmation') {
      const a = AFFIRMATIONS[crypto.randomInt(0, AFFIRMATIONS.length)];
      return await sendCard(
        formatBotCard({
          theme: 'stars',
          title: 'POSITIVE AFFIRMATION',
          statusBadge: 'MINDFUL',
          lines: [`🌸 <i>${escapeHtml(a)}</i>`],
        })
      );
    }

    if (cmd === 'pickup' || cmd === 'pickupline') {
      const target = extractMentionOrTarget(params.message, params.rawArgsText);
      const line = PICKUP_LINES[crypto.randomInt(0, PICKUP_LINES.length)];
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: 'SMOOTH PICKUP LINE',
          statusBadge: 'RIZZ',
          lines: [
            ...(target.hasTarget ? [`To <b>${escapeHtml(target.label)}</b>:`] : []),
            `💘 <i>${escapeHtml(line)}</i>`,
          ],
        })
      );
    }

    // --------------------------------------------------------
    // 5. REAL UTILITIES & LIVE CURRENCY CONVERTER
    // --------------------------------------------------------
    if (cmd === 'password') {
      const requestedLen = Number(params.args[0] || 16);
      const len = Number.isFinite(requestedLen) ? Math.max(8, Math.min(64, Math.trunc(requestedLen))) : 16;
      const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*_-+=';
      const bytes = crypto.randomBytes(len);
      const pwd = Array.from(bytes, (b) => charset[b % charset.length]).join('');
      return await sendCard(
        formatBotCard({
          theme: 'utility',
          title: 'CRYPTO PASSWORD GENERATOR',
          statusBadge: `${len} CHARS`,
          lines: [
            `Generated: <code>${escapeHtml(pwd)}</code>`,
            ...(isGroup
              ? ['⚠️ <i>Tip: Run /password in DM before using sensitive credentials.</i>']
              : ['Generated locally using Node crypto.randomBytes (not stored).']),
          ],
        })
      );
    }

    if (cmd === 'uuid') {
      const val = crypto.randomUUID();
      return await sendCard(
        formatBotCard({
          theme: 'utility',
          title: 'UUID V4 GENERATOR',
          statusBadge: 'RFC 4122',
          lines: [`UUID: <code>${val}</code>`],
        })
      );
    }

    if (cmd === 'currency') {
      const amount = Number(params.args[0]);
      const fromCur = (params.args[1] || '').toUpperCase().replace(/[^A-Z]/g, '');
      const toCur = (params.args[2] || '').toUpperCase().replace(/[^A-Z]/g, '');
      if (!Number.isFinite(amount) || amount <= 0 || fromCur.length !== 3 || toCur.length !== 3) {
        return await sendCard(
          formatBotCard({
            theme: 'utility',
            title: 'LIVE CURRENCY CONVERTER',
            statusBadge: 'USAGE',
            lines: [
              'Usage: <code>/currency &lt;amount&gt; &lt;FROM&gt; &lt;TO&gt;</code>',
              'Example: <code>/currency 100 USD INR</code> · <code>/currency 50 EUR USD</code>',
            ],
          })
        );
      }

      try {
        const resp = await fetch(`https://open.er-api.com/v6/latest/${fromCur}`, {
          signal: AbortSignal.timeout(7000),
        });
        const data = (await resp.json()) as {
          result?: string;
          time_last_update_utc?: string;
          rates?: Record<string, number>;
        };
        const rate = data?.rates?.[toCur];
        if (data?.result !== 'success' || typeof rate !== 'number') {
          return await sendCard(
            formatBotCard({
              theme: 'error',
              title: 'Unsupported Currency Pair',
              lines: [`Could not find live FX rate for <code>${escapeHtml(fromCur)} → ${escapeHtml(toCur)}</code>.`],
            })
          );
        }
        const converted = amount * rate;
        return await sendCard(
          formatBotCard({
            theme: 'utility',
            title: `FX CONVERSION · ${fromCur} → ${toCur}`,
            statusBadge: 'LIVE FX',
            lines: [
              `<b>${amount.toLocaleString()} ${escapeHtml(fromCur)}</b> = <b>${converted.toLocaleString(undefined, { maximumFractionDigits: 4 })} ${escapeHtml(toCur)}</b>`,
              `Rate: <code>1 ${escapeHtml(fromCur)} = ${rate.toFixed(6)} ${escapeHtml(toCur)}</code>`,
              ...(data.time_last_update_utc ? [`Updated: <i>${escapeHtml(data.time_last_update_utc)}</i>`] : []),
            ],
          })
        );
      } catch (err) {
        return await sendCard(
          formatBotCard({
            theme: 'error',
            title: 'Currency Service Timeout',
            lines: [`Error: <code>${escapeHtml(err instanceof Error ? err.message : 'timeout')}</code>`],
          })
        );
      }
    }

    if (cmd === 'morse') {
      const mode = (params.args[0] || '').toLowerCase();
      const body = mode === 'encode' || mode === 'decode' ? params.args.slice(1).join(' ') : params.rawArgsText;
      const clean = body.trim();
      if (!clean) {
        return await sendCard(
          formatBotCard({
            theme: 'utility',
            title: 'MORSE CODE CONVERTER',
            statusBadge: 'USAGE',
            lines: [
              'Usage: <code>/morse &lt;encode|decode&gt; &lt;text&gt;</code>',
              'Example: <code>/morse encode HELLO KRISH</code>',
            ],
          })
        );
      }
      const looksLikeMorse = /^[.\-\s/]+$/.test(clean);
      const isDecode = mode === 'decode' || (mode !== 'encode' && looksLikeMorse);
      const output = isDecode
        ? clean
            .split(/\s*\/\s*|\s{3,}/)
            .map((word) =>
              word
                .trim()
                .split(/\s+/)
                .map((sym) => MORSE_REVERSE[sym] || '?')
                .join('')
            )
            .join(' ')
        : clean
            .toUpperCase()
            .split(/\s+/)
            .map((word) =>
              word
                .split('')
                .map((ch) => MORSE_TABLE[ch] || '')
                .filter(Boolean)
                .join(' ')
            )
            .join(' / ');

      return await sendCard(
        formatBotCard({
          theme: 'utility',
          title: isDecode ? 'MORSE → TEXT' : 'TEXT → MORSE CODE',
          statusBadge: isDecode ? 'DECODED' : 'ENCODED',
          lines: [`Result: <code>${escapeHtml(output || '(empty)')}</code>`],
        })
      );
    }

    if (cmd === 'binary') {
      const mode = (params.args[0] || '').toLowerCase();
      const body = (mode === 'encode' || mode === 'decode' ? params.args.slice(1).join(' ') : params.rawArgsText).trim();
      if (!body) {
        return await sendCard(
          formatBotCard({
            theme: 'utility',
            title: 'BINARY CONVERTER',
            statusBadge: 'USAGE',
            lines: [
              'Usage: <code>/binary &lt;encode|decode&gt; &lt;text&gt;</code>',
              'Example: <code>/binary encode KRISH</code>',
            ],
          })
        );
      }
      const looksBinary = /^[01\s]+$/.test(body) && body.replace(/\s+/g, '').length % 8 === 0;
      const isDecode = mode === 'decode' || (mode !== 'encode' && looksBinary);
      let result = '';
      if (isDecode) {
        const chunks = body.replace(/\s+/g, '').match(/.{1,8}/g) || [];
        result = Buffer.from(chunks.map((b) => parseInt(b, 2))).toString('utf8');
      } else {
        result = Array.from(Buffer.from(body.slice(0, 120), 'utf8'))
          .map((byte) => byte.toString(2).padStart(8, '0'))
          .join(' ');
      }
      return await sendCard(
        formatBotCard({
          theme: 'utility',
          title: isDecode ? 'BINARY → UTF-8' : 'UTF-8 → BINARY',
          statusBadge: isDecode ? 'DECODED' : 'ENCODED',
          lines: [`<code>${escapeHtml(result)}</code>`],
        })
      );
    }

    if (cmd === 'reverse') {
      const text = params.rawArgsText.trim();
      if (!text) {
        return await sendCard(
          formatBotCard({
            theme: 'utility',
            title: 'REVERSE TEXT',
            lines: ['Usage: <code>/reverse &lt;text&gt;</code>'],
          })
        );
      }
      return await sendCard(
        formatBotCard({
          theme: 'utility',
          title: 'REVERSED TEXT',
          lines: [`<code>${escapeHtml(Array.from(text).reverse().join(''))}</code>`],
        })
      );
    }

    if (cmd === 'mock') {
      const text = params.rawArgsText.trim();
      if (!text) {
        return await sendCard(
          formatBotCard({
            theme: 'utility',
            title: 'MOCK CASE FORMATTER',
            lines: ['Usage: <code>/mock &lt;text&gt;</code>'],
          })
        );
      }
      let toggle = false;
      const mocked = text
        .split('')
        .map((c) => {
          if (/[a-z]/i.test(c)) {
            toggle = !toggle;
            return toggle ? c.toUpperCase() : c.toLowerCase();
          }
          return c;
        })
        .join('');
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: 'MOCK TEXT',
          lines: [`${escapeHtml(mocked)}`],
        })
      );
    }

    if (cmd === 'clap') {
      const text = params.rawArgsText.trim();
      if (!text) {
        return await sendCard(
          formatBotCard({
            theme: 'utility',
            title: 'CLAP FORMATTER',
            lines: ['Usage: <code>/clap &lt;your words&gt;</code>'],
          })
        );
      }
      const clapped = text.split(/\s+/).filter(Boolean).join(' 👏 ');
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: 'CLAP EMPHASIS',
          lines: [`👏 ${escapeHtml(clapped)} 👏`],
        })
      );
    }

    if (cmd === 'countdown') {
      const dateStr = (params.args[0] || '').trim();
      const title = params.args.slice(1).join(' ').trim() || dateStr;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return await sendCard(
          formatBotCard({
            theme: 'utility',
            title: 'DATE COUNTDOWN CALCULATOR',
            statusBadge: 'USAGE',
            lines: [
              'Usage: <code>/countdown &lt;YYYY-MM-DD&gt; [event title]</code>',
              'Example: <code>/countdown 2027-01-01 New Year</code>',
            ],
          })
        );
      }
      const targetMs = Date.parse(`${dateStr}T00:00:00Z`);
      if (!Number.isFinite(targetMs)) {
        return await sendCard(
          formatBotCard({
            theme: 'error',
            title: 'Invalid Date',
            lines: ['Please provide a valid calendar date in <code>YYYY-MM-DD</code> format.'],
          })
        );
      }
      const diffMs = targetMs - Date.now();
      const absMs = Math.abs(diffMs);
      const days = Math.floor(absMs / 86_400_000);
      const hours = Math.floor((absMs % 86_400_000) / 3_600_000);
      const mins = Math.floor((absMs % 3_600_000) / 60_000);
      return await sendCard(
        formatBotCard({
          theme: 'utility',
          title: `COUNTDOWN · ${title}`,
          statusBadge: diffMs >= 0 ? 'UPCOMING' : 'ELAPSED',
          lines: [
            `Target Date (UTC): <code>${escapeHtml(dateStr)}</code>`,
            diffMs >= 0
              ? `⏳ Remaining: <b>${days}d ${hours}h ${mins}m</b>`
              : `⏱️ Elapsed: <b>${days}d ${hours}h ${mins}m ago</b>`,
          ],
        })
      );
    }

    // --------------------------------------------------------
    // 6. COMMUNITY ENTERTAINMENT METERS
    // --------------------------------------------------------
    const target = extractMentionOrTarget(params.message, params.rawArgsText);
    const dayBucket = new Date().toISOString().slice(0, 10);

    if (cmd === 'iq') {
      const pct = deterministicPercent(`iq:${target.seedKey}:${dayBucket}`);
      const iq = Math.round(75 + (pct / 100) * 115);
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: 'DAILY IQ SCANNER',
          statusBadge: `${iq} IQ`,
          lines: [
            `Subject: <b>${escapeHtml(target.label)}</b>`,
            `Measured IQ: <b>${iq}</b> <code>[${formatMeterBar(pct)}]</code>`,
            iq >= 150 ? '🧠 Certified Einstein Mode' : iq >= 115 ? '✨ Big Brain Energy' : '😎 Pure Vibes Mode',
          ],
        })
      );
    }

    if (cmd === 'simp' || cmd === 'cute' || cmd === 'chad') {
      const pct = deterministicPercent(`${cmd}:${target.seedKey}:${dayBucket}`);
      const metaMap = {
        simp: { title: 'SIMP METER', emoji: '💘', badge: `${pct}% SIMP` },
        cute: { title: 'CUTENESS METER', emoji: '🌸', badge: `${pct}% CUTE` },
        chad: { title: 'GIGACHAD METER', emoji: '🗿', badge: `${pct}% CHAD` },
      }[cmd];
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: metaMap.title,
          statusBadge: metaMap.badge,
          lines: [
            `Member: <b>${escapeHtml(target.label)}</b>`,
            `${metaMap.emoji} Score: <b>${pct}%</b> <code>[${formatMeterBar(pct)}]</code>`,
          ],
        })
      );
    }

    if (cmd === 'respect') {
      pruneVoteStores();
      const id = crypto.randomBytes(4).toString('hex');
      const targetTxt = target.hasTarget ? target.label : 'everyone holding strong today';
      respectCounts.set(id, {
        voters: new Set([senderId]),
        targetLabel: targetTxt,
        ts: Date.now(),
      });
      return await sendCard(
        formatBotCard({
          theme: 'games',
          title: 'PAY RESPECTS (F)',
          statusBadge: '1 RESPECT',
          lines: [
            `🫡 <b>${escapeHtml(senderName)}</b> paid respects to <b>${escapeHtml(targetTxt)}</b>!`,
            'Total Respects: <b>1</b>',
          ],
        }),
        {
          inline_keyboard: [[{ text: '🫡 Press F to Pay Respects (1)', callback_data: `xact:f:${id}` }]],
        }
      );
    }

    return { handled: false, command: cmd, reason: 'unhandled_extra_cmd' };
  } catch (err) {
    return await sendCard(
      formatBotCard({
        theme: 'error',
        title: `Command /${cmd} Error`,
        lines: [escapeHtml(err instanceof Error ? err.message : 'Unexpected command error.')],
      }),
      undefined,
      `extra_error:${cmd}`
    );
  }
}

export async function handleExtraActiveCallbackQuery(callback: TelegramCallbackQuery): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
}> {
  const data = (callback.data || '').trim();
  const chatId = callback.message?.chat.id ?? callback.from.id;
  const messageId = callback.message?.message_id;
  const inlineMessageId = callback.inline_message_id;
  const userId = String(callback.from.id);
  const actorName =
    callback.from.username
      ? `@${callback.from.username}`
      : [callback.from.first_name, callback.from.last_name].filter(Boolean).join(' ') || 'Member';

  if (data.startsWith('xact:tod:')) {
    const modeArg = data.split(':')[2] || 'rand';
    const mode: 'TRUTH' | 'DARE' =
      modeArg === 'truth'
        ? 'TRUTH'
        : modeArg === 'dare'
          ? 'DARE'
          : crypto.randomInt(0, 2) === 0
            ? 'TRUTH'
            : 'DARE';
    const prompt =
      mode === 'TRUTH'
        ? TRUTH_PROMPTS[crypto.randomInt(0, TRUTH_PROMPTS.length)]
        : DARE_PROMPTS[crypto.randomInt(0, DARE_PROMPTS.length)];

    await editTelegramMessageText({
      chatId,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'games',
        title: `TRUTH OR DARE · ${mode}`,
        statusBadge: mode,
        lines: [
          `Picked by: <b>${escapeHtml(actorName)}</b>`,
          `${mode === 'TRUTH' ? '🔥' : '⚡'} <b>${escapeHtml(prompt)}</b>`,
        ],
        footer: 'Tap a button below for the next challenge!',
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: '🔥 Next Truth', callback_data: 'xact:tod:truth' },
            { text: '⚡ Next Dare', callback_data: 'xact:tod:dare' },
            { text: '🔀 Random', callback_data: 'xact:tod:rand' },
          ],
        ],
      },
    });
    await answerTelegramCallbackQuery(callback.id, `${mode} rolled!`);
    return { handled: true, reason: `xact_tod_${mode.toLowerCase()}` };
  }

  if (data.startsWith('xact:wyr:')) {
    const [, , side, id] = data.split(':');
    const state = wyrVotes.get(id || '');
    if (!state) {
      await answerTelegramCallbackQuery(callback.id, 'Poll expired. Start a fresh /wyr!', true);
      return { handled: true, reason: 'xact_wyr_expired' };
    }
    state.a.delete(userId);
    state.b.delete(userId);
    if (side === 'a') state.a.add(userId);
    else state.b.add(userId);

    const total = Math.max(1, state.a.size + state.b.size);
    const pctA = Math.round((state.a.size / total) * 100);
    const pctB = 100 - pctA;

    await editTelegramMessageText({
      chatId,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'games',
        title: 'WOULD YOU RATHER?',
        statusBadge: `${state.a.size + state.b.size} VOTES`,
        lines: [
          `🅰️ <b>${escapeHtml(state.prompt.a)}</b> — <b>${pctA}%</b> (${state.a.size})`,
          `🅱️ <b>${escapeHtml(state.prompt.b)}</b> — <b>${pctB}%</b> (${state.b.size})`,
          `Last vote: <b>${escapeHtml(actorName)}</b>`,
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: `🅰️ Option A (${state.a.size})`, callback_data: `xact:wyr:a:${id}` },
            { text: `🅱️ Option B (${state.b.size})`, callback_data: `xact:wyr:b:${id}` },
          ],
        ],
      },
    });
    await answerTelegramCallbackQuery(callback.id, `Voted Option ${side?.toUpperCase()}!`);
    return { handled: true, reason: `xact_wyr_${side}` };
  }

  if (data.startsWith('xact:nhie:')) {
    const [, , choice, id] = data.split(':');
    const state = nhieVotes.get(id || '');
    if (!state) {
      await answerTelegramCallbackQuery(callback.id, 'Poll expired. Start a fresh /nhie!', true);
      return { handled: true, reason: 'xact_nhie_expired' };
    }
    state.have.delete(userId);
    state.never.delete(userId);
    if (choice === 'have') state.have.add(userId);
    else state.never.add(userId);

    await editTelegramMessageText({
      chatId,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'games',
        title: 'NEVER HAVE I EVER',
        statusBadge: `${state.have.size + state.never.size} VOTES`,
        lines: [
          `🎭 <b>${escapeHtml(state.prompt)}</b>`,
          `🙋 I Have: <b>${state.have.size}</b> · 🙅 Never: <b>${state.never.size}</b>`,
        ],
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            { text: `🙋 I Have (${state.have.size})`, callback_data: `xact:nhie:have:${id}` },
            { text: `🙅 Never (${state.never.size})`, callback_data: `xact:nhie:never:${id}` },
          ],
        ],
      },
    });
    await answerTelegramCallbackQuery(callback.id, choice === 'have' ? 'Marked: I Have' : 'Marked: Never');
    return { handled: true, reason: `xact_nhie_${choice}` };
  }

  if (data.startsWith('xact:f:')) {
    const id = data.split(':')[2] || '';
    const state = respectCounts.get(id);
    if (!state) {
      await answerTelegramCallbackQuery(callback.id, 'Respect counter expired. Send /respect!', true);
      return { handled: true, reason: 'xact_f_expired' };
    }
    const already = state.voters.has(userId);
    state.voters.add(userId);
    const total = state.voters.size;
    await editTelegramMessageText({
      chatId,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'games',
        title: 'PAY RESPECTS (F)',
        statusBadge: `${total} RESPECT${total === 1 ? '' : 'S'}`,
        lines: [
          `🫡 Paid respects to <b>${escapeHtml(state.targetLabel)}</b>!`,
          `Total Respects: <b>${total}</b> · Latest: <b>${escapeHtml(actorName)}</b>`,
        ],
      }),
      replyMarkup: {
        inline_keyboard: [[{ text: `🫡 Press F to Pay Respects (${total})`, callback_data: `xact:f:${id}` }]],
      },
    });
    await answerTelegramCallbackQuery(callback.id, already ? 'Already paid respects! 🫡' : 'Respect paid! 🫡');
    return { handled: true, reason: 'xact_f_ok' };
  }

  return { handled: false, reason: 'unknown_xact_callback' };
}
