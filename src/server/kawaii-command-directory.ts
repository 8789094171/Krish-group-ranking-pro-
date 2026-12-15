/**
 * KRISH GROUP RANKING PRO — Complete 16-Category Directory + 10-Category Anime Help Center
 * + 12-Button Anime Home Menu Callback Router.
 * Dynamically verifies every listed command against ALL_BOT_COMMAND_NAMES so
 * unregistered or invented commands are never shown, and wires full inline
 * navigation (Previous / Next / Back / Home / Refresh / Details / Profile / Leaderboard / Settings / Help / Close).
 */

import { desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groupMembers,
  groups,
  promoCampaigns,
  promoPackages,
  tgUserProfiles,
  userAchievements,
} from '../db/schema.ts';
import { getTelegramActorContext } from './broadcast.ts';
import type { TelegramCallbackQuery } from './broadcast-commands.ts';
import {
  ALL_BOT_COMMAND_NAMES,
  BOT_COMMAND_REGISTRY,
  type BotCommandSpec,
} from './bot-registry.ts';
import {
  AnimeHelpMenu,
  AnimeInfoCard,
  AnimeInlineKeyboard,
  DECORATIVE_SEPARATOR,
  escapeReplyHtml,
  formatKawaiiCard,
  formatKawaiiErrorCard,
  KAWAII_FOOTER,
} from './bot-reply-formatter.ts';
import { ensureTgUserProfile } from './bot-ultimate-economy.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  buildRealGroupRankingSummaryCard,
  buildRealKawaiiProfileCard,
} from './kawaii-upgrade-commands.ts';
import { getOrCreateGroupSettings } from './platform.ts';
import {
  buildPersonalizedStartPayload,
  START_INLINE_KEYBOARD,
} from './promo-start-manager.ts';
import {
  answerTelegramCallbackQuery,
  deleteTelegramMessage,
  editTelegramMessageText,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';

export interface DirectoryCategorySpec {
  id: string;
  title: string;
  shortLabel: string;
  emoji: string;
  subtitle: string;
  defaultPermission: string;
  restrictedTo?: 'group_admin' | 'owner_or_admin';
  candidateCommands: string[];
}

function getRegistryByName(): Map<string, BotCommandSpec> {
  return new Map<string, BotCommandSpec>(
    BOT_COMMAND_REGISTRY.map((spec) => [spec.command, spec])
  );
}

/**
 * 10 Focused Kawaii Anime Help Center Categories (/help, /category)
 */
export const ANIME_HELP_CATEGORIES: readonly DirectoryCategorySpec[] = [
  {
    id: 'ranking',
    title: 'Ranking & Leaderboards',
    shortLabel: 'Ranking',
    emoji: '🏆',
    subtitle: 'Global, group, daily, weekly, monthly & all-time rankings',
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'rankings', 'globalrank', 'grouprank', 'userrank', 'daily', 'weekly',
      'monthly', 'alltime', 'topgroups', 'topusers', 'topgame', 'toplanguages',
      'rank', 'top', 'leaderboard', 'myrank', 'compare', 'groupcompare', 'wrapped',
    ],
  },
  {
    id: 'members',
    title: 'Members & Profiles',
    shortLabel: 'Members',
    emoji: '👥',
    subtitle: 'Member intelligence, profiles, activity, badges & achievements',
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'profile', 'userinfo', 'memberinfo', 'memberhistory', 'memberactivity',
      'memberstats', 'memberrank', 'memberbadges', 'memberachievements',
      'myactivity', 'mybadges', 'mysettings', 'mygroups', 'bio', 'setbio', 'id',
    ],
  },
  {
    id: 'games',
    title: 'Games & Arena',
    shortLabel: 'Games',
    emoji: '🎮',
    subtitle: 'Interactive games, Wordle, Hangman, Cricket, Quizzes & Game History',
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'games', 'game', 'quiz', 'aiquiz', 'trivia', 'wordle', 'hangman',
      'wordchain', 'cricket', 'chess', 'mines', 'blackjack', 'tictactoe',
      'connect4', 'gamehistory', 'gamestats', 'gameleaderboard', 'dailychallenge',
    ],
  },
  {
    id: 'economy',
    title: 'Economy & Rewards',
    shortLabel: 'Economy',
    emoji: '💰',
    subtitle: 'Coins, XP vault, daily rewards, streaks, shop & virtual pets',
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'dailyreward', 'dailybonus', 'rewards', 'streak', 'streakfreeze', 'streakrescue',
      'xpvault', 'missions', 'dailymission', 'weeklychest', 'trophies', 'shop',
      'inventory', 'pet', 'adopt', 'garden', 'stars', 'plans',
    ],
  },
  {
    id: 'ai',
    title: 'AI Center',
    shortLabel: 'AI',
    emoji: '🤖',
    subtitle: 'Gemini AI chat, recaps, group reports, insights, quizzes & studio',
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'ai', 'aihelp', 'aisummary', 'aiinsights', 'aigroupreport', 'aiquiz',
      'aiassistant', 'ask', 'chat', 'catchup', 'recap', 'recentrecaps',
      'aipersona', 'image', 'translate', 'summarize', 'code',
    ],
  },
  {
    id: 'search',
    title: 'Search & Discovery',
    shortLabel: 'Search',
    emoji: '🔍',
    subtitle: 'Privacy-safe group, channel, bot, username, RTO & phone format lookup',
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'search', 'username', 'groupsearch', 'channelsearch', 'botsearch',
      'vehicleinfo', 'numinfo', 'directory', 'discover', 'searchgroups',
      'searchcommand', 'wiki', 'define', 'weather', 'news', 'movie',
    ],
  },
  {
    id: 'promotion',
    title: 'Promotion & Ads Center',
    shortLabel: 'Promotion',
    emoji: '📢',
    subtitle: 'Opt-in Telegram promotion packages, ad studio & campaign analytics',
    defaultPermission: 'All Members / Admin Approval',
    candidateCommands: [
      'promotion', 'packages', 'promote', 'ads', 'createad', 'editad', 'deletead',
      'pausead', 'resumead', 'myads', 'mycampaigns', 'adstats', 'adpreview',
      'campaigninfo', 'promotionhistory', 'promotionhelp', 'adsadmin', 'pendingads',
    ],
  },
  {
    id: 'administration',
    title: 'Administration & Moderation',
    shortLabel: 'Administration',
    emoji: '🛡️',
    subtitle: 'Group moderation, member approvals, locks, anti-spam & admin controls',
    defaultPermission: 'Group Admin / Bot Owner',
    restrictedTo: 'owner_or_admin',
    candidateCommands: [
      'adminpanel', 'commandstats', 'featurestatus', 'ownerpanel', 'approve',
      'unapprove', 'approved', 'ban', 'unban', 'mute', 'unmute', 'kick',
      'warn', 'warnings', 'purge', 'lock', 'unlock', 'antispam', 'antiflood',
      'automod', 'broadcast', 'gbroadcast',
    ],
  },
  {
    id: 'settings',
    title: 'Settings & Automation',
    shortLabel: 'Settings',
    emoji: '⚙️',
    subtitle: 'Personal preferences, group toggles, welcome messages & auto-rules',
    defaultPermission: 'Public / Group Admin',
    candidateCommands: [
      'settings', 'mysettings', 'welcome', 'setwelcome', 'welcomeon', 'welcomeoff',
      'goodbye', 'autoapprove', 'autoreply', 'autodelete', 'rules', 'grouphealth',
      'groupactivity', 'groupgrowth', 'groupstats', 'groupinsights', 'groupmilestones',
    ],
  },
];

/**
 * Legacy 16-Category Directory (Preserved 100% for backward compatibility)
 */
export const DIRECTORY_CATEGORIES: readonly DirectoryCategorySpec[] = [
  {
    id: 'ranking',
    title: '1. Ranking & Leaderboard',
    shortLabel: 'Ranking',
    emoji: '🏆',
    subtitle: 'Live global, daily, weekly & monthly group and member standings',
    defaultPermission: 'Public (All Members)',
    candidateCommands: [
      'rank', 'top', 'leaderboard', 'daily', 'weekly', 'monthly', 'myrank',
      'rankinfo', 'xp', 'level', 'stats', 'top10', 'top20', 'top50', 'top100',
      'grouprank', 'dailytop', 'weeklytop', 'monthlytop', 'countrytop', 'compare',
      'points', 'score', 'rankhistory', 'globalrank', 'mytop', 'refreshrank',
    ],
  },
  {
    id: 'profile',
    title: '2. User Profile & Member Info',
    shortLabel: 'Profiles',
    emoji: '🌸',
    subtitle: 'Personal profiles, XP, bios, avatars, tracked groups & member activity',
    defaultPermission: 'Public (All Members)',
    candidateCommands: [
      'id', 'info', 'profile', 'avatar', 'bio', 'setbio', 'mygroups',
      'activity', 'userstats', 'myprofile', 'myachievements', 'myrewards',
      'streak', 'badges', 'trophy', 'memberinfo', 'memberstats', 'memberhistory',
      'memberrank', 'memberbadges', 'memberachievements', 'myactivity', 'mybadges', 'mysettings',
    ],
  },
  {
    id: 'groupinfo',
    title: '3. Group Information',
    shortLabel: 'Group Info',
    emoji: '🏰',
    subtitle: 'Verified group identity, member counts, admin lists & live activity',
    defaultPermission: 'Public (Group Members)',
    candidateCommands: [
      'groupinfo', 'groupstats', 'groupid', 'members', 'adminlist', 'admins',
      'groupactivity', 'online', 'onlinecount', 'membercount', 'groupmembers',
      'groupadmins', 'grouphealth', 'groupgrowth', 'groupinsights', 'groupmilestones', 'rules', 'link',
    ],
  },
  {
    id: 'adminmgmt',
    title: '4. Admin Management',
    shortLabel: 'Admins',
    emoji: '⚡',
    subtitle: 'Promote/demote chat admins, inspect admin roles & audit logs',
    defaultPermission: 'Group Admin / Bot Owner',
    candidateCommands: [
      'promote', 'demote', 'admin', 'admins', 'adminlist', 'addadmin',
      'removeadmin', 'adminlog', 'adminhelp', 'groupadmins', 'staff',
      'adminpanel', 'commandstats', 'featurestatus',
    ],
  },
  {
    id: 'moderation',
    title: '5. Moderation & Security',
    shortLabel: 'Moderation',
    emoji: '🛡️',
    subtitle: 'Chat locks, mutes, bans, warnings, purges, pins & security guards',
    defaultPermission: 'Group Admin',
    candidateCommands: [
      'mute', 'unmute', 'ban', 'unban', 'kick', 'warn', 'warnings',
      'resetwarn', 'resetwarns', 'purge', 'pin', 'unpin', 'lock', 'unlock',
      'antispam', 'antiflood', 'antilink', 'slowmode', 'automod',
    ],
  },
  {
    id: 'welcome',
    title: '6. Welcome & Goodbye',
    shortLabel: 'Welcome',
    emoji: '🎀',
    subtitle: 'Automated greetings, custom welcome messages, banners & toggles',
    defaultPermission: 'Group Admin',
    candidateCommands: [
      'welcome', 'setwelcome', 'welcomeon', 'welcomeoff', 'goodbye',
      'setgoodbye', 'goodbyeon', 'goodbyeoff', 'setwelcomeimg', 'setwelcomephoto',
      'greeting', 'autotoast', 'autoapprove',
    ],
  },
  {
    id: 'fun',
    title: '7. Fun & Entertainment',
    shortLabel: 'Fun & Memes',
    emoji: '✨',
    subtitle: 'Social interactions, quotes, jokes, coin flips, 8-Ball & couple ratings',
    defaultPermission: 'Public (All Members)',
    candidateCommands: [
      'coin', 'coinflip', '8ball', 'roll', 'dice', 'joke', 'roast',
      'compliment', 'quote', 'fact', 'truth', 'dare', 'love', 'ship',
      'flames', 'hug', 'slap', 'pat', 'bonk', 'fortune', 'meme',
    ],
  },
  {
    id: 'games',
    title: '8. Games & Activities',
    shortLabel: 'Games',
    emoji: '🎮',
    subtitle: 'Multiplayer quiz, Wordle, WordChain, Hangman, Cricket, Chess & Mines',
    defaultPermission: 'Public (All Members)',
    candidateCommands: [
      'game', 'games', 'quiz', 'aiquiz', 'trivia', 'riddle', 'wordgame', 'wordchain',
      'dailychallenge', 'wordle', 'hangman', 'stophangman', 'wordsearch',
      'wordgrid', 'tictactoe', 'connect4', 'chess', 'mines', 'blackjack',
      'cricket', 'cricketscore', 'crickettop', 'mathgame', 'treasure',
      'gameleaderboard', 'gamestats', 'gamehistory', 'dailyreward',
    ],
  },
  {
    id: 'messagetools',
    title: '9. Message Tools',
    shortLabel: 'Messages',
    emoji: '💬',
    subtitle: 'Reply utilities, polls, filters, notes, whispers & message inspection',
    defaultPermission: 'Public / Admin for filters',
    candidateCommands: [
      'reply', 'replyinfo', 'quote', 'msginfo', 'searchmsg', 'msghistory',
      'msgstats', 'editmsg', 'delmsg', 'quickpoll', 'groupvote', 'save',
      'get', 'groupnotes', 'whisper', 'filter', 'filters', 'badword',
    ],
  },
  {
    id: 'ai',
    title: '10. AI Assistant',
    shortLabel: 'AI Studio',
    emoji: '🔮',
    subtitle: 'Gemini & multi-model chat, image generation, vision, voice & translation',
    defaultPermission: 'Public (All Members)',
    candidateCommands: [
      'ai', 'aihelp', 'aiinsights', 'aigroupreport', 'aiassistant', 'aiquiz',
      'ask', 'chat', 'explain', 'rewrite', 'gpt', 'claude', 'web',
      'see', 'geminivision', 'image', 'getdraw', 'editimg', 'rmbg', 'genvid',
      'voice', 'translate', 'summarize', 'autosum', 'grammar', 'code',
      'aichat', 'clearai', 'setpersona', 'aidescribe',
    ],
  },
  {
    id: 'stats',
    title: '11. Group Statistics',
    shortLabel: 'Statistics',
    emoji: '📊',
    subtitle: 'Hourly/daily/weekly/monthly activity, active users, growth & reports',
    defaultPermission: 'Public (Group Members)',
    candidateCommands: [
      'stats', 'groupstats', 'activeusers', 'growth', 'dailyactivity',
      'weeklyactivity', 'monthlyactivity', 'topchatters', 'messagecount',
      'health', 'analytics', 'dailyreport', 'weeklyreport', 'monthlyreport',
      'export', 'reports', 'groupinsights', 'groupmilestones',
    ],
  },
  {
    id: 'utility',
    title: '12. Utility Commands',
    shortLabel: 'Utilities',
    emoji: '⚙️',
    subtitle: 'Calculators, QR codes, privacy-safe search, weather, news & crypto',
    defaultPermission: 'Public (All Members)',
    candidateCommands: [
      'search', 'username', 'groupsearch', 'channelsearch', 'botsearch', 'vehicleinfo', 'numinfo',
      'calc', 'scientific', 'qr', 'qrcode', 'qrstyle', 'qrgroup', 'base64',
      'hash', 'passgen', 'colorhex', 'encrypt', 'decrypt', 'weather',
      'news', 'movie', 'crypto', 'cx', 'time', 'remind', 'wiki', 'define',
    ],
  },
  {
    id: 'automation',
    title: '13. Automation',
    shortLabel: 'Automation',
    emoji: '🤖',
    subtitle: 'Auto-reply keywords, auto-delete timers, auto-approve, taggers & promos',
    defaultPermission: 'Group Admin',
    candidateCommands: [
      'autoreply', 'autoapprove', 'automod', 'autodelete', 'setdeletetime',
      'autoclean', 'cleanservice', 'cleanedited', 'cleanlinks', 'addkeyword',
      'delkeyword', 'keywords', 'tagall', 'tagadmins', 'tagstop',
    ],
  },
  {
    id: 'botinfo',
    title: '14. Bot Information',
    shortLabel: 'Bot Info',
    emoji: '🎀',
    subtitle: 'Bot status, about, uptime, ping, smart help navigation & version',
    defaultPermission: 'Public (All Members)',
    candidateCommands: [
      'start', 'help', 'allcommands', 'category', 'searchcommand', 'menu',
      'commands', 'about', 'ping', 'uptime', 'alive', 'status', 'version',
      'updates', 'changelog', 'roadmap', 'support', 'contact', 'feedback',
      'feature_request', 'donate', 'stars', 'free', 'plans',
    ],
  },
  {
    id: 'owner',
    title: '15. Owner & Developer Tools',
    shortLabel: 'Owner Tools',
    emoji: '👑',
    subtitle: 'Owner control panel, broadcasts, system health, clones & maintenance',
    defaultPermission: 'Bot Owner / Platform Admin',
    restrictedTo: 'owner_or_admin',
    candidateCommands: [
      'ownerpanel', 'adminpanel', 'commandstats', 'featurestatus', 'ownerstats',
      'ownerinfo', 'broadcast', 'gbroadcast', 'cbroadcast', 'maintenance',
      'backup', 'logs', 'system', 'webhook', 'restart', 'systemhealth',
      'databasehealth', 'addbot', 'mybots', 'clones', 'groupremove',
      'groupblock', 'groupunblock', 'boardrestore', 'groupaudit',
    ],
  },
  {
    id: 'petgarden',
    title: '16. Pet & Garden',
    shortLabel: 'Pet & Garden',
    emoji: '🌱',
    subtitle: 'Adopt & care for virtual pets, grow magic garden crops & collect rewards',
    defaultPermission: 'Public (All Members)',
    candidateCommands: [
      'pet', 'adopt', 'feed', 'playpet', 'petprofile', 'garden', 'plant',
      'harvest', 'shop', 'inventory', 'dailybonus', 'dailyreward', 'rewards',
    ],
  },
];

function permissionLabel(spec: BotCommandSpec | undefined, fallback: string): string {
  if (!spec) return fallback;
  if (spec.access === 'admin') return 'Bot Owner / Admin';
  if (spec.access === 'group_admin') return 'Group Admin';
  if (spec.access === 'broadcast_user') return 'Authorized / Admin';
  return 'All Members (Free)';
}

export function resolveCategoryCommands(cat: DirectoryCategorySpec): BotCommandSpec[] {
  const byName = getRegistryByName();
  const seen = new Set<string>();
  const resolved: BotCommandSpec[] = [];
  for (const name of cat.candidateCommands) {
    const clean = name.toLowerCase();
    if (!ALL_BOT_COMMAND_NAMES.has(clean) || seen.has(clean)) continue;
    const spec = byName.get(clean);
    if (!spec) continue;
    seen.add(clean);
    resolved.push(spec);
  }
  return resolved;
}

export function findAnimeCategoryIndex(query?: string | null): number {
  const q = (query || '').trim().toLowerCase();
  if (!q || q === 'all' || q === 'home') return -1;
  if (/^\d+$/.test(q)) {
    const num = parseInt(q, 10);
    if (num >= 1 && num <= ANIME_HELP_CATEGORIES.length) return num - 1;
  }
  const exact = ANIME_HELP_CATEGORIES.findIndex(
    (c) => c.id === q || c.shortLabel.toLowerCase() === q
  );
  if (exact >= 0) return exact;

  const aliases: Array<[RegExp, string]> = [
    [/^(rank|ranking|rankings|leaderboard|top|wrapped)$/i, 'ranking'],
    [/^(member|members|profile|profiles|user|badges|achievements)$/i, 'members'],
    [/^(game|games|arena|quiz|wordle|hangman|cricket)$/i, 'games'],
    [/^(econ|economy|coins|xp|reward|rewards|shop|pet|streak|vault)$/i, 'economy'],
    [/^(ai|assistant|gemini|recap|catchup|insights)$/i, 'ai'],
    [/^(search|lookup|directory|discover|vehicle|num|username)$/i, 'search'],
    [/^(promo|promotion|ad|ads|campaign|campaigns|packages)$/i, 'promotion'],
    [/^(admin|administration|mod|moderation|owner|security|approve)$/i, 'administration'],
    [/^(setting|settings|config|welcome|automation|group)$/i, 'settings'],
  ];
  for (const [rx, targetId] of aliases) {
    if (rx.test(q)) {
      return ANIME_HELP_CATEGORIES.findIndex((c) => c.id === targetId);
    }
  }
  return ANIME_HELP_CATEGORIES.findIndex(
    (c) =>
      c.title.toLowerCase().includes(q) ||
      c.candidateCommands.some((cmd) => cmd === q)
  );
}

export function findDirectoryCategoryIndex(query?: string | null): number {
  const q = (query || '').trim().toLowerCase();
  if (!q || q === 'all' || q === 'home' || q === 'categories') return -1;
  if (/^\d+$/.test(q)) {
    const num = parseInt(q, 10);
    if (num >= 1 && num <= DIRECTORY_CATEGORIES.length) return num - 1;
  }
  const exactId = DIRECTORY_CATEGORIES.findIndex((c) => c.id === q);
  if (exactId >= 0) return exactId;

  const aliases: Array<[RegExp, string]> = [
    [/^(rank|ranking|rankings|leaderboard|top|xp|level)$/i, 'ranking'],
    [/^(profile|profiles|user|member|bio|avatar|mygroups)$/i, 'profile'],
    [/^(groupinfo|group|groups|groupid|members|online)$/i, 'groupinfo'],
    [/^(admin|admins|adminlist|promote|demote)$/i, 'adminmgmt'],
    [/^(mod|moderation|security|ban|mute|warn|lock|automod)$/i, 'moderation'],
    [/^(welcome|goodbye|greeting|autoapprove)$/i, 'welcome'],
    [/^(fun|entertainment|meme|coin|8ball|love|ship)$/i, 'fun'],
    [/^(game|games|quiz|trivia|cricket|wordle|hangman)$/i, 'games'],
    [/^(msg|message|messages|messagetools|poll|whisper|filter)$/i, 'messagetools'],
    [/^(ai|krish|assistant|image|vision|gpt|claude|translate)$/i, 'ai'],
    [/^(stat|stats|statistics|analytics|activity|report|reports)$/i, 'stats'],
    [/^(util|utility|utilities|tools|smarttools|calc|qr|crypto|weather|news|search)$/i, 'utility'],
    [/^(auto|automation|autoreply|autodelete|tag|tagall|keywords|links)$/i, 'automation'],
    [/^(bot|botinfo|info|help|version|updates|ping|alive|about|uptime)$/i, 'botinfo'],
    [/^(owner|dev|developer|clones|bots|broadcast|maintenance|backup)$/i, 'owner'],
    [/^(pet|pets|adopt|feed|playpet|petprofile|garden|plant|harvest|petgarden)$/i, 'petgarden'],
  ];
  for (const [rx, targetId] of aliases) {
    if (rx.test(q)) {
      const idx = DIRECTORY_CATEGORIES.findIndex((c) => c.id === targetId);
      if (idx >= 0) return idx;
    }
  }
  return DIRECTORY_CATEGORIES.findIndex(
    (c) =>
      c.title.toLowerCase().includes(q) ||
      c.shortLabel.toLowerCase().includes(q) ||
      c.candidateCommands.some((cmd) => cmd === q)
  );
}

/**
 * Smart 10-Category Anime Help Center Overview
 */
export function buildAnimeHelpOverview(params: {
  botUsername: string | null;
  isOwnerOrAdmin: boolean;
}): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const items = ANIME_HELP_CATEGORIES.map((cat) => {
    const count = resolveCategoryCommands(cat).length;
    const lock = cat.restrictedTo === 'owner_or_admin' && !params.isOwnerOrAdmin ? ' 🔒' : '';
    return {
      label: `${cat.emoji} ${cat.shortLabel}${lock} (${count})`,
      description: cat.subtitle,
    };
  });

  const text = AnimeHelpMenu({
    title: 'KRISH Anime Help Center',
    subtitle: `Active Bot: ${params.botUsername ? `@${params.botUsername}` : '@cchatfightbot'} · ${ALL_BOT_COMMAND_NAMES.size} live registered commands`,
    totalCommands: ALL_BOT_COMMAND_NAMES.size,
    pageLabel: '10 ANIME SUITES',
    items,
    footer: 'Tap a suite below · /allcommands · /category <name> · /searchcommand <word>',
  });

  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < ANIME_HELP_CATEGORIES.length; i += 2) {
    const pair = ANIME_HELP_CATEGORIES.slice(i, i + 2);
    rows.push(
      pair.map((cat, j) => ({
        text: `${cat.emoji} ${cat.shortLabel}`,
        callback_data: `ahelp:cat:${i + j}:1`,
      }))
    );
  }
  rows.push([
    { text: '📚 All Commands', callback_data: 'allcmd:1' },
    { text: '🗂️ 16-Suite Directory', callback_data: 'dir:home' },
  ]);

  const replyMarkup = AnimeInlineKeyboard(rows, {
    homeCallback: 'home:main',
    closeCallback: 'kui:close',
  }) as { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };

  return { text, replyMarkup };
}

export function buildAnimeCategoryPage(params: {
  catIndex: number;
  page: number;
  isOwnerOrAdmin: boolean;
}): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const safeIdx = Math.max(0, Math.min(ANIME_HELP_CATEGORIES.length - 1, params.catIndex));
  const cat = ANIME_HELP_CATEGORIES[safeIdx];
  const cmds = resolveCategoryCommands(cat);
  const pageSize = 7;
  const totalPages = Math.max(1, Math.ceil(cmds.length / pageSize));
  const safePage = Math.max(1, Math.min(totalPages, params.page));
  const slice = cmds.slice((safePage - 1) * pageSize, safePage * pageSize);

  const items = slice.map((spec) => ({
    label: `/${spec.command}`,
    description: `${spec.description} (${permissionLabel(spec, cat.defaultPermission)})`,
  }));

  const text = AnimeHelpMenu({
    title: `${cat.emoji} ${cat.title}`,
    subtitle: `${cat.subtitle}${cat.restrictedTo === 'owner_or_admin' && !params.isOwnerOrAdmin ? ' · 🔒 Admin/Owner Only' : ''}`,
    totalCommands: cmds.length,
    pageLabel: `PAGE ${safePage}/${totalPages}`,
    items,
    footer: `Usage hint: /searchcommand <keyword> · Total in suite: ${cmds.length}`,
  });

  const prevCb =
    safePage > 1
      ? `ahelp:cat:${safeIdx}:${safePage - 1}`
      : `ahelp:cat:${(safeIdx - 1 + ANIME_HELP_CATEGORIES.length) % ANIME_HELP_CATEGORIES.length}:1`;
  const nextCb =
    safePage < totalPages
      ? `ahelp:cat:${safeIdx}:${safePage + 1}`
      : `ahelp:cat:${(safeIdx + 1) % ANIME_HELP_CATEGORIES.length}:1`;

  const replyMarkup = AnimeInlineKeyboard(
    [
      [
        { text: '♡ My Profile', callback_data: 'kui:profile' },
        { text: '🏆 Rankings', callback_data: 'home:rankings' },
      ],
    ],
    {
      prev: { text: safePage > 1 ? '♡ Previous' : '♡ Prev Suite', callbackData: prevCb },
      next: { text: safePage < totalPages ? '✧ Next' : '✧ Next Suite', callbackData: nextCb },
      backCallback: 'ahelp:home',
      homeCallback: 'home:main',
      refreshCallback: `ahelp:cat:${safeIdx}:${safePage}`,
      closeCallback: 'kui:close',
    }
  ) as { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };

  return { text, replyMarkup };
}

/**
 * Paginated Master Command Index (/allcommands) — dynamically computed from BOT_COMMAND_REGISTRY
 */
export function buildAllCommandsPage(page: number): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
  totalCommands: number;
  totalPages: number;
  currentPage: number;
} {
  const sorted = [...BOT_COMMAND_REGISTRY].sort((a, b) => a.command.localeCompare(b.command));
  const pageSize = 14;
  const totalCommands = sorted.length;
  const totalPages = Math.max(1, Math.ceil(totalCommands / pageSize));
  const currentPage = Math.max(1, Math.min(totalPages, Math.floor(page) || 1));
  const slice = sorted.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const items = slice.map((spec) => ({
    label: `/${spec.command}`,
    description: `${spec.description} [${spec.category}]`,
  }));

  const text = AnimeHelpMenu({
    title: 'All Registered Commands',
    subtitle: `Showing ${(currentPage - 1) * pageSize + 1}–${Math.min(currentPage * pageSize, totalCommands)} of ${totalCommands} live commands`,
    totalCommands,
    pageLabel: `PAGE ${currentPage}/${totalPages}`,
    items,
    footer: 'Use /searchcommand <keyword> to jump directly to any command.',
  });

  const prevPage = currentPage > 1 ? currentPage - 1 : totalPages;
  const nextPage = currentPage < totalPages ? currentPage + 1 : 1;

  const replyMarkup = AnimeInlineKeyboard(
    [
      [
        { text: '🌸 10 Help Suites', callback_data: 'ahelp:home' },
        { text: '🗂️ 16 Categories', callback_data: 'dir:home' },
      ],
    ],
    {
      prev: { text: `♡ Prev (${prevPage})`, callbackData: `allcmd:${prevPage}` },
      next: { text: `✧ Next (${nextPage})`, callbackData: `allcmd:${nextPage}` },
      homeCallback: 'home:main',
      refreshCallback: `allcmd:${currentPage}`,
      closeCallback: 'kui:close',
    }
  ) as { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };

  return { text, replyMarkup, totalCommands, totalPages, currentPage };
}

/**
 * Smart Command Search (/searchcommand <keyword>)
 */
export function searchRegisteredCommands(keyword: string, limit = 15): BotCommandSpec[] {
  const q = keyword.trim().toLowerCase().replace(/^\/+/, '');
  if (!q) return [];
  const exact: BotCommandSpec[] = [];
  const prefix: BotCommandSpec[] = [];
  const contains: BotCommandSpec[] = [];

  for (const spec of BOT_COMMAND_REGISTRY) {
    const cmd = spec.command.toLowerCase();
    const descText = spec.description.toLowerCase();
    const cat = spec.category.toLowerCase();
    if (cmd === q) {
      exact.push(spec);
    } else if (cmd.startsWith(q)) {
      prefix.push(spec);
    } else if (cmd.includes(q) || descText.includes(q) || cat.includes(q)) {
      contains.push(spec);
    }
  }
  return [...exact, ...prefix, ...contains].slice(0, limit);
}

export function buildDirectoryOverview(params: {
  botUsername: string | null;
  isOwnerOrAdmin: boolean;
}): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const catLines = DIRECTORY_CATEGORIES.map((cat) => {
    const cmds = resolveCategoryCommands(cat);
    const lockTag = cat.restrictedTo === 'owner_or_admin' && !params.isOwnerOrAdmin ? ' 🔒' : '';
    return `${cat.emoji} <b>${escapeReplyHtml(cat.title)}</b>${lockTag} — <code>${cmds.length} cmds</code>`;
  });

  const text = formatKawaiiCard({
    theme: 'help',
    title: '16-Category Command Directory',
    statusBadge: `${ALL_BOT_COMMAND_NAMES.size} REGISTERED`,
    lines: [
      `Active Bot: <b>${params.botUsername ? `@${escapeReplyHtml(params.botUsername)}` : '@cchatfightbot'}</b>`,
      `Total Verified Commands: <b>${ALL_BOT_COMMAND_NAMES.size}</b>`,
      'Every command shown below is verified &amp; registered in the live backend.',
      'All core &amp; basic features are <b>100% FREE</b> for every member!',
    ],
    expandableTitle: 'ALL 16 COMMAND CATEGORIES',
    expandableDetails: catLines,
    nextAction: 'Tap any category below or run /help <category|1-16> to inspect commands.',
  });

  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < DIRECTORY_CATEGORIES.length; i += 2) {
    const chunk = DIRECTORY_CATEGORIES.slice(i, i + 2);
    rows.push(
      chunk.map((c, j) => ({
        text: `${c.emoji} ${i + j + 1}. ${c.shortLabel}`,
        callback_data: `dir:cat:${i + j}:1`,
      }))
    );
  }

  rows.push([
    { text: '🌸 10 Anime Suites', callback_data: 'ahelp:home' },
    { text: '📚 All Commands', callback_data: 'allcmd:1' },
  ]);
  rows.push([
    { text: '♡ My Profile', callback_data: 'kui:profile' },
    { text: '✧ Group Ranking', callback_data: 'kui:grprank' },
  ]);
  rows.push([
    { text: '⚙️ Settings', callback_data: 'kui:settings' },
    { text: '୨୧ Home', callback_data: 'home:main' },
    { text: '✕ Close', callback_data: 'kui:close' },
  ]);

  return { text, replyMarkup: { inline_keyboard: rows } };
}

export function buildCategoryPage(params: {
  catIndex: number;
  page: number;
  isOwnerOrAdmin: boolean;
}): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const safeCatIdx = Math.max(0, Math.min(DIRECTORY_CATEGORIES.length - 1, params.catIndex));
  const cat = DIRECTORY_CATEGORIES[safeCatIdx];
  const cmds = resolveCategoryCommands(cat);
  const pageSize = 6;
  const totalPages = Math.max(1, Math.ceil(cmds.length / pageSize));
  const safePage = Math.max(1, Math.min(totalPages, params.page));
  const start = (safePage - 1) * pageSize;
  const pageCmds = cmds.slice(start, start + pageSize);

  const cmdBlocks = pageCmds.map((spec) => {
    const usage = escapeReplyHtml(spec.usage || `/${spec.command}`);
    const perm = escapeReplyHtml(permissionLabel(spec, cat.defaultPermission));
    return [
      `✧ <code>/${escapeReplyHtml(spec.command)}</code> — ${escapeReplyHtml(spec.description)}`,
      `  Usage: <code>${usage}</code> · Perm: <b>${perm}</b>`,
    ].join('\n');
  });

  const restrictedWarning =
    cat.restrictedTo === 'owner_or_admin' && !params.isOwnerOrAdmin
      ? '⚠️ Restricted category: Execution requires Bot Owner or Authorized Admin.'
      : null;

  const text = [
    '<blockquote>',
    `╭━━━〔 ୨୧ ${escapeReplyHtml(cat.title.toUpperCase())} ୨୧ 〕━━━╮`,
    '',
    `${cat.emoji} <b>${escapeReplyHtml(cat.subtitle)}</b>`,
    `♡ Required Permission: <b>${escapeReplyHtml(cat.defaultPermission)}</b>`,
    `✧ Page <b>${safePage}/${totalPages}</b> · Verified Commands: <b>${cmds.length}</b>`,
    restrictedWarning ? `🔒 <i>${restrictedWarning}</i>` : '',
    '',
    '╭─〔 ✧ COMMANDS ✧ 〕',
    ...cmdBlocks.map((b) =>
      b
        .split('\n')
        .map((line) => `│ ${line}`)
        .join('\n')
    ),
    '╰──────────────',
    '',
    `╰${DECORATIVE_SEPARATOR}╯`,
    KAWAII_FOOTER,
    '</blockquote>',
  ]
    .filter(Boolean)
    .join('\n');

  const prevTarget =
    safePage > 1
      ? `dir:cat:${safeCatIdx}:${safePage - 1}`
      : `dir:cat:${(safeCatIdx - 1 + DIRECTORY_CATEGORIES.length) % DIRECTORY_CATEGORIES.length}:1`;
  const nextTarget =
    safePage < totalPages
      ? `dir:cat:${safeCatIdx}:${safePage + 1}`
      : `dir:cat:${(safeCatIdx + 1) % DIRECTORY_CATEGORIES.length}:1`;

  const replyMarkup = {
    inline_keyboard: [
      [
        {
          text: safePage > 1 ? '♡ Previous' : '♡ Prev Category',
          callback_data: prevTarget,
        },
        {
          text: `${safePage}/${totalPages}`,
          callback_data: `dir:cat:${safeCatIdx}:${safePage}`,
        },
        {
          text: safePage < totalPages ? '✧ Next' : '✧ Next Category',
          callback_data: nextTarget,
        },
      ],
      [
        { text: '♡ My Profile', callback_data: 'kui:profile' },
        { text: '✧ Group Ranking', callback_data: 'kui:grprank' },
      ],
      [
        { text: '୨୧ Back', callback_data: 'dir:home' },
        { text: '୨୧ Home', callback_data: 'home:main' },
        { text: '✧ Refresh', callback_data: `dir:cat:${safeCatIdx}:${safePage}` },
        { text: '✕ Close', callback_data: 'kui:close' },
      ],
    ],
  };

  return { text, replyMarkup };
}

/**
 * Safely renders a panel into the callback message — automatically falls back to
 * sendTelegramMessage if the original message was a photo (where editMessageText cannot edit captions).
 */
async function renderPanelOrFallback(params: {
  chatId: string | number;
  messageId: number;
  text: string;
  replyMarkup?: { inline_keyboard: Array<Array<Record<string, unknown>>> };
}): Promise<void> {
  const edited = await editTelegramMessageText({
    chatId: params.chatId,
    messageId: params.messageId,
    parseMode: 'HTML',
    text: params.text,
    replyMarkup: params.replyMarkup,
  });
  if (!edited) {
    await sendTelegramMessage({
      chatId: params.chatId,
      parseMode: 'HTML',
      text: params.text,
      replyMarkup: params.replyMarkup,
    });
  }
}

// Short duplicate-click guard (prevents rapid double-tap races)
const recentCallbackClicks = new Map<string, number>();

function isDuplicateRapidClick(userId: number, messageId: number, data: string): boolean {
  const now = Date.now();
  if (recentCallbackClicks.size > 400) {
    for (const [k, ts] of recentCallbackClicks.entries()) {
      if (now - ts > 4000) recentCallbackClicks.delete(k);
    }
  }
  const key = `${userId}:${messageId}:${data}`;
  const prev = recentCallbackClicks.get(key);
  if (prev && now - prev < 650) {
    return true;
  }
  recentCallbackClicks.set(key, now);
  return false;
}

export async function handleDirectoryAndKawaiiCallback(
  callback: TelegramCallbackQuery,
  botUsername: string | null
): Promise<{ handled: boolean; reason: string }> {
  const data = (callback.data || '').trim();
  if (
    !data.startsWith('dir:') &&
    !data.startsWith('kui:') &&
    !data.startsWith('home:') &&
    !data.startsWith('ahelp:') &&
    !data.startsWith('allcmd:')
  ) {
    return { handled: false, reason: 'not_directory_or_kawaii_callback' };
  }

  const chatId = callback.message?.chat.id;
  const messageId = callback.message?.message_id;
  const chatType = callback.message?.chat.type || 'private';
  const isGroup = chatType === 'group' || chatType === 'supergroup';

  if (!chatId || !messageId) {
    await answerTelegramCallbackQuery(callback.id, 'Menu session expired — run /start to reopen.', true).catch(() => {});
    return { handled: true, reason: 'missing_callback_message' };
  }

  if (isDuplicateRapidClick(callback.from.id, messageId, data)) {
    await answerTelegramCallbackQuery(callback.id, 'Already updating ✧', false).catch(() => {});
    return { handled: true, reason: 'duplicate_click_debounced' };
  }

  try {
    const [actor, ownerOk] = await Promise.all([
      getTelegramActorContext(callback.from.id, callback.from.username),
      isBotOwner(callback.from.id, callback.from.username),
    ]);
    const isOwnerOrAdmin = actor.isAdmin || ownerOk;

    // --------------------------------------------------------
    // HOME MENU — 12-BUTTON ANIME WORLD CALLBACK ROUTER
    // --------------------------------------------------------
    if (data === 'home:main' || data === 'kui:start_refresh') {
      const personalized = await buildPersonalizedStartPayload({
        user: callback.from,
        chatId,
        isGroup,
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text: personalized.caption,
        replyMarkup: START_INLINE_KEYBOARD,
      });
      await answerTelegramCallbackQuery(callback.id, 'Welcome Home ✧');
      return { handled: true, reason: 'home_main_viewed' };
    }

    if (data === 'home:rankings') {
      const rankCard = await buildRealGroupRankingSummaryCard(isGroup ? chatId : undefined);
      await renderPanelOrFallback({
        chatId,
        messageId,
        text: rankCard,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '🏆 Full Leaderboard', callback_data: 'lb:a:10:1:' },
              { text: '♡ My Profile', callback_data: 'kui:profile' },
            ],
            [
              { text: '🌸 Ranking Commands', callback_data: 'ahelp:cat:0:1' },
            ],
          ],
          {
            homeCallback: 'home:main',
            refreshCallback: 'home:rankings',
            closeCallback: 'kui:close',
          }
        ),
      });
      await answerTelegramCallbackQuery(callback.id, 'Rankings Suite loaded 🏆');
      return { handled: true, reason: 'home_rankings_viewed' };
    }

    if (data === 'home:members') {
      const profileCard = await buildRealKawaiiProfileCard({
        targetUser: callback.from,
        chatId,
        isGroup,
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text: profileCard,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '🌸 Achievements', callback_data: 'home:achievements' },
              { text: '👥 Member Commands', callback_data: 'ahelp:cat:1:1' },
            ],
          ],
          {
            homeCallback: 'home:main',
            refreshCallback: 'home:members',
            closeCallback: 'kui:close',
          }
        ),
      });
      await answerTelegramCallbackQuery(callback.id, 'Members Suite loaded 👥');
      return { handled: true, reason: 'home_members_viewed' };
    }

    if (data === 'home:games') {
      const uid = String(callback.from.id);
      const prof = await ensureTgUserProfile(callback.from);
      const text = AnimeInfoCard({
        theme: 'games',
        headerLabel: '୨୧ 🎮 ANIME GAME ARENA 🎮 ୨୧',
        title: 'Games & Competitive Arena',
        badge: 'LIVE GAMES',
        lines: [
          `Player: <b>${escapeReplyHtml(callback.from.first_name || 'Member')}</b> (Lv.${prof.level})`,
          `Balance: <b>${Number(prof.coins || 0).toLocaleString()} coins</b> · XP: <code>${Number(prof.xp || 0).toLocaleString()}</code>`,
          '✧ <code>/wordle</code> · <code>/hangman</code> · <code>/cricket</code> · <code>/quiz</code>',
          '✧ <code>/aiquiz</code> — Live Gemini AI Trivia Challenge',
          '✧ <code>/gamehistory</code> — Your real match ledger &amp; PNG Game Card',
          '✧ <code>/dailyreward</code> — Claim your 24h Coins &amp; XP gift',
          `✧ User ID: <code>${uid}</code>`,
        ],
        nextAction: 'Run any game command above or browse all Games commands below.',
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '🎮 All Game Commands', callback_data: 'ahelp:cat:2:1' },
              { text: '💰 Economy', callback_data: 'home:economy' },
            ],
          ],
          {
            homeCallback: 'home:main',
            refreshCallback: 'home:games',
            closeCallback: 'kui:close',
          }
        ),
      });
      await answerTelegramCallbackQuery(callback.id, 'Game Arena loaded 🎮');
      return { handled: true, reason: 'home_games_viewed' };
    }

    if (data === 'home:economy') {
      const prof = await ensureTgUserProfile(callback.from);
      const text = AnimeInfoCard({
        theme: 'stars',
        headerLabel: '୨୧ 💰 ANIME ECONOMY VAULT 💰 ୨୧',
        title: 'Your Coins, XP & Rewards',
        badge: `LV.${prof.level}`,
        lines: [
          `Coins Balance: <b>${Number(prof.coins || 0).toLocaleString()} coins</b>`,
          `Total XP: <b>${Number(prof.xp || 0).toLocaleString()} XP</b>`,
          `Daily Streak: <b>${Number(prof.streakDays || 0)} days</b>`,
          '✧ <code>/dailyreward</code> — Claim daily coins &amp; XP',
          '✧ <code>/xpvault</code> · <code>/missions</code> · <code>/weeklychest</code>',
          '✧ <code>/shop</code> · <code>/inventory</code> · <code>/pet</code> · <code>/garden</code>',
        ],
        nextAction: 'Run /dailyreward right now to claim your real daily bonus!',
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '💰 Economy Commands', callback_data: 'ahelp:cat:3:1' },
              { text: '🌸 Achievements', callback_data: 'home:achievements' },
            ],
          ],
          {
            homeCallback: 'home:main',
            refreshCallback: 'home:economy',
            closeCallback: 'kui:close',
          }
        ),
      });
      await answerTelegramCallbackQuery(callback.id, 'Economy Vault loaded 💰');
      return { handled: true, reason: 'home_economy_viewed' };
    }

    if (data === 'home:ai') {
      const aiReady = Boolean((process.env.GEMINI_API_KEY || '').trim());
      const text = AnimeInfoCard({
        theme: 'ai',
        headerLabel: '୨୧ 🤖 KRISH AI CENTER 🤖 ୨୧',
        title: 'Gemini AI Intelligence Suite',
        badge: aiReady ? 'GEMINI ONLINE' : 'KEY NEEDED',
        lines: [
          `Engine Status: <b>${aiReady ? 'Connected (Gemini AI Ready)' : 'Awaiting GEMINI_API_KEY configuration'}</b>`,
          '✧ <code>/ai &lt;question&gt;</code> · <code>/aiassistant &lt;prompt&gt;</code> — Direct AI chat',
          '✧ <code>/aisummary</code> · <code>/catchup</code> · <code>/recap</code> — Conversation summaries',
          '✧ <code>/aiinsights</code> · <code>/aigroupreport</code> — Live group analytics + PNG card',
          '✧ <code>/aiquiz [topic]</code> — Interactive AI quiz with inline answers',
          '✧ <code>/aihelp</code> — Complete AI prompt &amp; privacy guide',
        ],
        nextAction: 'Try /aihelp or /aiquiz to start with real Gemini AI!',
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '🤖 AI Commands', callback_data: 'ahelp:cat:4:1' },
              { text: '📊 Analytics', callback_data: 'home:analytics' },
            ],
          ],
          {
            homeCallback: 'home:main',
            refreshCallback: 'home:ai',
            closeCallback: 'kui:close',
          }
        ),
      });
      await answerTelegramCallbackQuery(callback.id, 'AI Center loaded 🤖');
      return { handled: true, reason: 'home_ai_viewed' };
    }

    if (data === 'home:search') {
      const text = AnimeInfoCard({
        theme: 'utility',
        headerLabel: '୨୧ 🔍 PRIVACY-SAFE SEARCH HUB 🔍 ୨୧',
        title: 'Smart Public Lookup & Discovery',
        badge: 'PRIVACY SAFE',
        lines: [
          '✧ <code>/search &lt;query&gt;</code> — Unified directory search',
          '✧ <code>/username &lt;@handle&gt;</code> — Public Telegram user/group/channel lookup',
          '✧ <code>/groupsearch &lt;topic&gt;</code> — Discover public tracked communities',
          '✧ <code>/channelsearch &lt;topic&gt;</code> — Search registered channels',
          '✧ <code>/botsearch &lt;keyword&gt;</code> — Search bot commands &amp; modules',
          '✧ <code>/vehicleinfo &lt;MH-01&gt;</code> — Public Indian RTO state/office prefix info',
          '✧ <code>/numinfo &lt;+91...&gt;</code> — Public ITU country code &amp; format validator',
          '<i>🛡️ Zero private phone numbers, addresses, or owner PII are ever exposed.</i>',
        ],
        nextAction: 'Run any lookup command above with your query.',
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '🔍 Search Commands', callback_data: 'ahelp:cat:5:1' },
              { text: '📚 All Commands', callback_data: 'allcmd:1' },
            ],
          ],
          {
            homeCallback: 'home:main',
            refreshCallback: 'home:search',
            closeCallback: 'kui:close',
          }
        ),
      });
      await answerTelegramCallbackQuery(callback.id, 'Search Hub loaded 🔍');
      return { handled: true, reason: 'home_search_viewed' };
    }

    if (data === 'home:promotion') {
      const [pkgCountRow, campCountRow] = await Promise.all([
        db.select({ count: sql<number>`count(*)::int` }).from(promoPackages),
        db.select({ count: sql<number>`count(*)::int` }).from(promoCampaigns),
      ]);
      const pkgCount = Number(pkgCountRow[0]?.count || 0);
      const campCount = Number(campCountRow[0]?.count || 0);
      const text = AnimeInfoCard({
        theme: 'broadcast',
        headerLabel: '୨୧ 📢 TELEGRAM PROMOTION CENTER 📢 ୨୧',
        title: 'Genuine Opt-In Advertisement Studio',
        badge: `${pkgCount} PACKAGES`,
        lines: [
          `Active Promotion Packages: <b>${pkgCount}</b> (1K+ to 50K+ Audience)`,
          `Recorded Campaigns: <b>${campCount}</b>`,
          '✧ <code>/promotion</code> · <code>/packages</code> — Browse audience tiers',
          '✧ <code>/createad</code> · <code>/myads</code> · <code>/adpreview</code> — Manage ads',
          '✧ <code>/promote</code> · <code>/mycampaigns</code> · <code>/adstats</code> — Verified reports',
          '<i>🛡️ Only admin-approved ads delivered to explicitly opted-in groups/channels.</i>',
        ],
        nextAction: 'Run /promotion or /packages to inspect live tiers.',
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '📢 Promotion Commands', callback_data: 'ahelp:cat:6:1' },
              { text: '💎 Plans', callback_data: 'sub_plans' },
            ],
          ],
          {
            homeCallback: 'home:main',
            refreshCallback: 'home:promotion',
            closeCallback: 'kui:close',
          }
        ),
      });
      await answerTelegramCallbackQuery(callback.id, 'Promotion Center loaded 📢');
      return { handled: true, reason: 'home_promotion_viewed' };
    }

    if (data === 'home:analytics') {
      const [grpRow, memRow, msgRow] = await Promise.all([
        db.select({ count: sql<number>`count(*)::int` }).from(groups),
        db.select({ count: sql<number>`count(*)::int` }).from(tgUserProfiles),
        db.select({ total: sql<number>`coalesce(sum(${groups.totalVerifiedEvents}), 0)::bigint` }).from(groups),
      ]);
      const text = AnimeInfoCard({
        theme: 'statistics',
        headerLabel: '୨୧ 📊 LIVE ANALYTICS DECK 📊 ୨୧',
        title: 'Group & Network Telemetry',
        badge: 'LIVE DB',
        lines: [
          `Tracked Communities: <b>${Number(grpRow[0]?.count || 0).toLocaleString()}</b>`,
          `Registered Profiles: <b>${Number(memRow[0]?.count || 0).toLocaleString()}</b>`,
          `Verified Messages Counted: <b>${Number(msgRow[0]?.total || 0).toLocaleString()}</b>`,
          '✧ <code>/grouphealth</code> · <code>/groupactivity</code> · <code>/groupgrowth</code>',
          '✧ <code>/groupinsights</code> · <code>/groupmilestones</code> · <code>/groupcompare</code>',
          '✧ <code>/wrapped</code> — Generate Vertical 1080×1920 Anime Wrapped Story PNG',
        ],
        nextAction: 'Run /groupinsights or /groupmilestones inside any tracked group.',
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '🏆 Rankings', callback_data: 'home:rankings' },
              { text: '🤖 AI Center', callback_data: 'home:ai' },
            ],
          ],
          {
            homeCallback: 'home:main',
            refreshCallback: 'home:analytics',
            closeCallback: 'kui:close',
          }
        ),
      });
      await answerTelegramCallbackQuery(callback.id, 'Analytics Deck loaded 📊');
      return { handled: true, reason: 'home_analytics_viewed' };
    }

    if (data === 'home:achievements') {
      const uid = String(callback.from.id);
      const [prof, unlocked] = await Promise.all([
        ensureTgUserProfile(callback.from),
        db
          .select()
          .from(userAchievements)
          .where(eq(userAchievements.telegramUserId, uid))
          .orderBy(desc(userAchievements.unlockedAt))
          .limit(8),
      ]);
      const badgeLines =
        unlocked.length > 0
          ? unlocked.map(
              (a) => `${escapeReplyHtml(a.badgeIcon || '★')} <b>${escapeReplyHtml(a.badgeTitle || a.badgeKey)}</b>`
            )
          : [
              `★ <b>Level ${prof.level} Challenger</b> — Active Member`,
              ...(Number(prof.streakDays || 0) >= 3
                ? [`🔥 <b>${prof.streakDays}-Day Streak Keeper</b>`]
                : []),
              '<i>Use /dailyreward, chat in groups &amp; play games to unlock more badges!</i>',
            ];
      const text = AnimeInfoCard({
        theme: 'ranking',
        headerLabel: '୨୧ 🌸 ANIME ACHIEVEMENTS 🌸 ୨୧',
        title: `${callback.from.first_name || 'Member'}'s Trophies & Badges`,
        badge: `${unlocked.length} TROPHIES`,
        lines: [
          `Level: <b>Lv.${prof.level}</b> · XP: <code>${Number(prof.xp || 0).toLocaleString()}</code>`,
          ...badgeLines,
          '✧ Run <code>/memberachievements</code> or <code>/mybadges</code> for your PNG Achievement Card!',
        ],
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '♡ My Profile', callback_data: 'kui:profile' },
              { text: '💰 Economy', callback_data: 'home:economy' },
            ],
          ],
          {
            homeCallback: 'home:main',
            refreshCallback: 'home:achievements',
            closeCallback: 'kui:close',
          }
        ),
      });
      await answerTelegramCallbackQuery(callback.id, 'Achievements loaded 🌸');
      return { handled: true, reason: 'home_achievements_viewed' };
    }

    if (data === 'home:allcommands') {
      const view = buildAllCommandsPage(1);
      await renderPanelOrFallback({
        chatId,
        messageId,
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, `${view.totalCommands} commands loaded 📚`);
      return { handled: true, reason: 'home_allcommands_viewed' };
    }

    if (data === 'home:help' || data === 'ahelp:home') {
      const overview = buildAnimeHelpOverview({ botUsername, isOwnerOrAdmin });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text: overview.text,
        replyMarkup: overview.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, 'Anime Help Center loaded 🆘');
      return { handled: true, reason: 'ahelp_home_viewed' };
    }

    if (data.startsWith('ahelp:cat:')) {
      const parts = data.split(':');
      const catIdx = Number(parts[2]);
      const page = Number(parts[3] || '1');
      if (!Number.isInteger(catIdx) || catIdx < 0 || catIdx >= ANIME_HELP_CATEGORIES.length) {
        await answerTelegramCallbackQuery(callback.id, 'Menu expired — run /help to refresh.', true);
        return { handled: true, reason: 'ahelp_invalid_category' };
      }
      const view = buildAnimeCategoryPage({
        catIndex: catIdx,
        page: Number.isInteger(page) && page >= 1 ? page : 1,
        isOwnerOrAdmin,
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, `${ANIME_HELP_CATEGORIES[catIdx].shortLabel} suite ✧`);
      return { handled: true, reason: `ahelp_cat_${ANIME_HELP_CATEGORIES[catIdx].id}` };
    }

    if (data.startsWith('allcmd:')) {
      const page = Number(data.split(':')[1] || '1');
      const view = buildAllCommandsPage(Number.isInteger(page) && page >= 1 ? page : 1);
      await renderPanelOrFallback({
        chatId,
        messageId,
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, `Page ${view.currentPage}/${view.totalPages}`);
      return { handled: true, reason: `allcmd_page_${view.currentPage}` };
    }

    // --------------------------------------------------------
    // LEGACY + CORE KUI & DIR CALLBACKS (100% PRESERVED)
    // --------------------------------------------------------
    if (data === 'kui:close') {
      const del = await deleteTelegramMessage({ chatId, messageId });
      if (!del.ok) {
        await renderPanelOrFallback({
          chatId,
          messageId,
          text: formatKawaiiCard({
            theme: 'help',
            title: 'Panel Closed',
            statusBadge: 'CLOSED',
            lines: ['Run /start or /help anytime to reopen this menu.'],
          }),
        }).catch(() => {});
      }
      await answerTelegramCallbackQuery(callback.id, 'Menu closed ♡');
      return { handled: true, reason: 'kui_closed' };
    }

    if (data === 'kui:profile') {
      const profileCard = await buildRealKawaiiProfileCard({
        targetUser: callback.from,
        chatId,
        isGroup,
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text: profileCard,
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '✧ Group Ranking', callback_data: 'kui:grprank' },
              { text: '📖 16 Categories', callback_data: 'dir:home' },
            ],
            [
              { text: '✧ Refresh', callback_data: 'kui:profile' },
              { text: '୨୧ Home', callback_data: 'home:main' },
              { text: '✕ Close', callback_data: 'kui:close' },
            ],
          ],
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'Profile loaded ♡');
      return { handled: true, reason: 'kui_profile_viewed' };
    }

    if (data === 'kui:grprank') {
      const rankCard = await buildRealGroupRankingSummaryCard(isGroup ? chatId : undefined);
      await renderPanelOrFallback({
        chatId,
        messageId,
        text: rankCard,
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '♡ My Profile', callback_data: 'kui:profile' },
              { text: '🏆 Full Leaderboard', callback_data: 'lb:a:10:1:' },
            ],
            [
              { text: '✧ Refresh', callback_data: 'kui:grprank' },
              { text: '୨୧ Home', callback_data: 'home:main' },
              { text: '✕ Close', callback_data: 'kui:close' },
            ],
          ],
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'Ranking summary loaded ✧');
      return { handled: true, reason: 'kui_grprank_viewed' };
    }

    if (data === 'kui:settings' || data === 'home:settings') {
      if (!isGroup) {
        const text = AnimeInfoCard({
          theme: 'settings',
          headerLabel: '୨୧ ⚙️ PERSONAL SETTINGS ⚙️ ୨୧',
          title: 'Account & Bot Preferences',
          badge: 'DM MODE',
          lines: [
            '✧ <code>/mysettings</code> — View &amp; toggle your personal preferences',
            '✧ <code>/setbio &lt;text&gt;</code> — Customize your profile bio',
            '✧ <code>/settings</code> — Run inside a group (as Admin) to configure anti-spam, anti-flood, welcome &amp; locks',
          ],
          nextAction: 'Tap Settings Commands below or run /mysettings.',
        });
        await renderPanelOrFallback({
          chatId,
          messageId,
          text,
          replyMarkup: AnimeInlineKeyboard(
            [
              [
                { text: '⚙️ Settings Commands', callback_data: 'ahelp:cat:8:1' },
                { text: '♡ My Profile', callback_data: 'kui:profile' },
              ],
            ],
            {
              homeCallback: 'home:main',
              closeCallback: 'kui:close',
            }
          ),
        });
        await answerTelegramCallbackQuery(callback.id, 'Personal settings loaded ⚙️');
        return { handled: true, reason: 'kui_settings_dm_view' };
      }

      if (!isOwnerOrAdmin) {
        const tgPerm = await isTelegramChatAdministrator(chatId, callback.from.id);
        if (!tgPerm.isAdmin) {
          await answerTelegramCallbackQuery(
            callback.id,
            'Group Administrator permission required to manage settings.',
            true
          );
          return { handled: true, reason: 'kui_settings_permission_denied' };
        }
      }

      const [group] = await db
        .select()
        .from(groups)
        .where(eq(groups.telegramChatId, String(chatId)))
        .limit(1);
      if (!group) {
        await answerTelegramCallbackQuery(
          callback.id,
          'Run /settings in this group first to initialize group settings.',
          true
        );
        return { handled: true, reason: 'kui_settings_group_unregistered' };
      }

      const settings = await getOrCreateGroupSettings(group.id);
      await renderPanelOrFallback({
        chatId,
        messageId,
        text: formatKawaiiCard({
          theme: 'settings',
          title: `Group Settings — ${group.title}`,
          statusBadge: 'ADMIN PANEL',
          lines: [
            `Welcome Messages: <b>${settings.welcomeEnabled ? 'ON 🟢' : 'OFF 🔴'}</b>`,
            `Goodbye Messages: <b>${settings.goodbyeEnabled ? 'ON 🟢' : 'OFF 🔴'}</b>`,
            `Anti-Spam Shield: <b>${settings.antiSpamEnabled ? 'ON 🟢' : 'OFF 🔴'}</b>`,
            `Anti-Flood Guard: <b>${settings.antiFloodEnabled ? `ON 🟢 (${settings.floodMaxMessages}/${settings.floodWindowSeconds}s)` : 'OFF 🔴'}</b>`,
            `Rules Configured: <b>${settings.rulesText ? 'Yes' : 'Not set'}</b>`,
          ],
          nextAction: 'Tap any toggle below to update live group settings.',
        }),
        replyMarkup: {
          inline_keyboard: [
            [
              { text: `Welcome: ${settings.welcomeEnabled ? 'ON' : 'OFF'}`, callback_data: `cfg:${group.id}:welcome` },
              { text: `Goodbye: ${settings.goodbyeEnabled ? 'ON' : 'OFF'}`, callback_data: `cfg:${group.id}:goodbye` },
            ],
            [
              { text: `Anti-Spam: ${settings.antiSpamEnabled ? 'ON' : 'OFF'}`, callback_data: `cfg:${group.id}:antispam` },
              { text: `Anti-Flood: ${settings.antiFloodEnabled ? 'ON' : 'OFF'}`, callback_data: `cfg:${group.id}:antiflood` },
            ],
            [
              { text: '🛡️ Auto-Mod', callback_data: `kmod:${group.id}:refresh` },
              { text: '୨୧ Home', callback_data: 'home:main' },
              { text: '✕ Close', callback_data: 'kui:close' },
            ],
          ],
        },
      });
      await answerTelegramCallbackQuery(callback.id, 'Group settings loaded ♡');
      return { handled: true, reason: 'kui_settings_opened' };
    }

    if (data === 'dir:home') {
      const overview = buildDirectoryOverview({ botUsername, isOwnerOrAdmin });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text: overview.text,
        replyMarkup: overview.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, '16 Command Categories loaded ♡');
      return { handled: true, reason: 'dir_home_viewed' };
    }

    if (data.startsWith('dir:cat:')) {
      const parts = data.split(':');
      const catIdx = Number(parts[2]);
      const page = Number(parts[3] || '1');
      if (!Number.isInteger(catIdx) || catIdx < 0 || catIdx >= DIRECTORY_CATEGORIES.length) {
        await answerTelegramCallbackQuery(callback.id, 'Invalid or expired directory button.', true);
        return { handled: true, reason: 'dir_invalid_category' };
      }
      const targetCat = DIRECTORY_CATEGORIES[catIdx];
      if (targetCat.restrictedTo === 'owner_or_admin' && !isOwnerOrAdmin) {
        await answerTelegramCallbackQuery(
          callback.id,
          'Bot Owner / Admin permission notice: restricted commands cannot be run by standard members.',
          false
        );
      } else {
        await answerTelegramCallbackQuery(callback.id, `${targetCat.shortLabel} commands ♡`);
      }

      const view = buildCategoryPage({
        catIndex: catIdx,
        page: Number.isInteger(page) && page >= 1 ? page : 1,
        isOwnerOrAdmin,
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
      return { handled: true, reason: `dir_cat_${targetCat.id}` };
    }

    await answerTelegramCallbackQuery(callback.id, 'Button action expired. Run /help to refresh.', true);
    return { handled: true, reason: 'dir_unrecognized_action' };
  } catch (err) {
    await answerTelegramCallbackQuery(callback.id, 'Could not refresh view.', false).catch(() => {});
    await renderPanelOrFallback({
      chatId,
      messageId,
      text: formatKawaiiErrorCard({
        reason: err instanceof Error ? err.message : 'Unable to process menu button.',
        solution: 'Run /help or /start to open a fresh menu.',
      }),
    }).catch(() => {});
    return { handled: true, reason: 'dir_callback_error' };
  }
}
