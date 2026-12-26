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
  UNAVAILABLE_API_COMMANDS,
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
import {
  buildMenuRefreshRecoveryPayload,
  deleteMenuSession,
  getMenuSession,
  popMenuSessionHistory,
} from './menu-session-manager.ts';

export interface DirectoryCategorySpec {
  id: string;
  title: string;
  shortLabel: string;
  emoji: string;
  subtitle: string;
  hindiNote?: string;
  examples?: string[];
  disabledNotice?: string;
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
 * 20 Contextual Help Categories (/help, /category) — strictly verified against BOT_COMMAND_REGISTRY
 */
export const ANIME_HELP_CATEGORIES: readonly DirectoryCategorySpec[] = [
  {
    id: 'basic',
    title: '1. Basic & Quick Start',
    shortLabel: 'Basic',
    emoji: '🌸',
    subtitle: 'Start menu, Help browser, live bot Pulse, Group overview & Handbook',
    hindiNote: 'Bot start karne, help menu kholne aur group overview dekhne ke basic commands.',
    examples: ['/start', '/help', '/pulse', '/handbook'],
    defaultPermission: 'All Members (Free)',
    candidateCommands: ['start', 'help', 'menu', 'pulse', 'group', 'handbook', 'guide', 'quickstart', 'features', 'ping', 'alive'],
  },
  {
    id: 'rankings',
    title: '2. Rankings & Group Battles',
    shortLabel: 'Rankings',
    emoji: '🏆',
    subtitle: 'Daily, weekly, monthly leaderboards, top groups & Group vs Group battles',
    hindiNote: 'Daily/weekly rankings, top groups leaderboard aur weekly group battle commands.',
    examples: ['/rank', '/topgroups', '/groupbattle'],
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'rankings', 'rank', 'top', 'leaderboard', 'daily', 'weekly', 'monthly',
      'alltime', 'topgroups', 'topmembers', 'topusers', 'grouprank', 'globalrank',
      'myrank', 'groupbattle', 'joinbattle', 'battlestats', 'battlehistory',
      'halloffame', 'weeklywinners', 'compare', 'groupcompare', 'wrapped',
    ],
  },
  {
    id: 'aura',
    title: '3. Aura & Shards',
    shortLabel: 'Aura',
    emoji: '✨',
    subtitle: 'Daily aura rolls, global Aura leaderboard & crystal shard progression',
    hindiNote: 'Roz aura roll karne, aura leaderboard aur shards check karne ke commands.',
    examples: ['/aura', '/auraboard', '/shard'],
    defaultPermission: 'All Members (Free)',
    candidateCommands: ['aura', 'auraboard', 'shard'],
  },
  {
    id: 'moderation',
    title: '4. Moderation',
    shortLabel: 'Moderation',
    emoji: '🔨',
    subtitle: 'Ban, delete+ban, unban, mute, unmute, kick, warn, delete+warn, unwarn & warns',
    hindiNote: 'Group admins ke liye ban, mute, kick aur warning control commands.',
    examples: ['/ban', '/dban', '/mute', '/warn', '/unwarn'],
    defaultPermission: 'Group Admin / Mod',
    restrictedTo: 'group_admin',
    candidateCommands: ['ban', 'dban', 'unban', 'mute', 'unmute', 'kick', 'warn', 'dwarn', 'unwarn', 'warns', 'resetwarn', 'resetwarns', 'warnlimit'],
  },
  {
    id: 'admintools',
    title: '5. Admin & Custom Mods',
    shortLabel: 'Admins & Mods',
    emoji: '⚡',
    subtitle: 'Promote, demote, purge, pin, tag members, custom group moderators & timed mods',
    hindiNote: 'Admins promote/demote, messages purge/pin aur custom group mods set karne ke tools.',
    examples: ['/admins', '/promote', '/purge', '/addmod', '/tmod'],
    defaultPermission: 'Group Admin / Owner',
    restrictedTo: 'group_admin',
    candidateCommands: [
      'promote', 'demote', 'memtag', 'purge', 'admins', 'adminlist',
      'addmod', 'tmod', 'mods', 'modlist', 'modinfo', 'modlogs',
      'pin', 'unpin', 'unpinall', 'del', 'tagall', 'tagadmins', 'tagstop',
      'allowcmd', 'disallowcmd', 'cmdaccess', 'unlimited', 'removeunlimited',
    ],
  },
  {
    id: 'protection',
    title: '6. Protection & Bio Shield',
    shortLabel: 'Protection',
    emoji: '🛡️',
    subtitle: 'Alexa Bio Link Shield, Anti-Spam, Anti-Flood, Bad Words, Anti-Link & Panic Lock',
    hindiNote: 'Anti-spam, anti-flood, bad-word filter, anti-link aur bio link protection.',
    examples: ['/bioprotection', '/protection', '/antispam on', '/panic'],
    defaultPermission: 'Group Admin',
    restrictedTo: 'group_admin',
    candidateCommands: [
      'secsettings', 'securitypro', 'protectmenu',
      'bioprotection', 'biostatus', 'biosettings', 'cleanbio',
      'protection', 'antispam', 'spamlimit', 'spamaction', 'spamclean',
      'antiflood', 'floodlimit', 'floodaction', 'floodstatus',
      'blockword', 'unblockword', 'blocklist', 'badwords',
      'nightmode', 'banstickerset', 'unbanstickerset', 'stickerfilter',
      'banemojiset', 'unbanemojiset', 'emojiprotect',
      'shortnamefilter', 'usernamefilter', 'photofilter',
      'fsub', 'addfsub', 'delfsub', 'fsublist',
      'antilink', 'lock', 'unlock', 'slowmode', 'automod', 'autodelete', 'panic',
    ],
  },
  {
    id: 'groupmgmt',
    title: '7. Group Configuration',
    shortLabel: 'Group Config',
    emoji: '🏰',
    subtitle: 'Rules, welcome/goodbye greetings, join toggles, group modes & auto-approve',
    hindiNote: 'Group rules, welcome/goodbye messages, settings aur member auto-approve options.',
    examples: ['/rules', '/setrules', '/offrules', '/onjoin', '/offjoin'],
    defaultPermission: 'Members / Group Admin',
    candidateCommands: [
      'rules', 'setrules', 'offrules', 'onjoin', 'onleave', 'offjoin', 'offleave',
      'settings', 'groupinfo', 'groupid', 'groupmode', 'groupbot', 'quiet', 'chatty',
      'welcome', 'setwelcome', 'welcomeon', 'welcomeoff', 'goodbye', 'setgoodbye',
      'autoapprove', 'approve', 'unapprove', 'approved', 'members', 'membercount', 'onlinecount',
    ],
  },
  {
    id: 'members',
    title: '8. Member Info & Privacy',
    shortLabel: 'Members',
    emoji: '👤',
    subtitle: 'Profiles, XP level info, bios, activity stats, privacy controls & policy/terms',
    hindiNote: 'Apna profile, XP level, progress, bio aur privacy settings dekhne ke commands.',
    examples: ['/profile', '/levelinfo', '/privacyon', '/policy'],
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'profile', 'levelinfo', 'myprogress', 'userinfo', 'memberinfo', 'memberhistory',
      'memberactivity', 'memberstats', 'memberrank', 'memberbadges', 'memberachievements',
      'myactivity', 'mybadges', 'mysettings', 'mygroups', 'bio', 'setbio', 'id',
      'privacyon', 'privacyoff', 'policy', 'terms', 'notifyon', 'notifyoff',
    ],
  },
  {
    id: 'social',
    title: '9. Social, Bonds & Memos',
    shortLabel: 'Social & Memo',
    emoji: '💞',
    subtitle: 'Hugs, slaps, roasts, ships, AFK status, bonds, coffee & personal memos',
    hindiNote: 'Fun social actions, AFK status aur personal saved memos/notes commands.',
    examples: ['/hug', '/ship', '/bond', '/memo', '/afk'],
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'hug', 'slap', 'roast', 'bonk', 'pat', 'ship', 'pair', 'bond',
      'afk', 'mynameis', 'save', 'memo', 'forget', 'coffee',
    ],
  },
  {
    id: 'economy',
    title: '10. Economy, Duels & Armory',
    shortLabel: 'Economy',
    emoji: '💰',
    subtitle: 'Wallet, Shop, Buffs, Steal, Give, Tip, Duels, Duel Shop & Slot Machine',
    hindiNote: 'Wallet coins, shop items, 1v1 duels, coin share/tip aur casino games.',
    examples: ['/bal', '/shop', '/steal', '/duel', '/duelshop'],
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'balance', 'bal', 'wallet', 'shop', 'buff', 'steal', 'give', 'tip',
      'duel', 'duelaccept', 'dueldecline', 'luck', 'duelboard', 'duelstats', 'topduel',
      'duelshop', 'rob', 'boost', 'drop', 'slot', 'toss',
    ],
  },
  {
    id: 'wordgames',
    title: '11. Word Games & Boards',
    shortLabel: 'Word Games',
    emoji: '🔤',
    subtitle: 'Word Chain, Grid, Carry, Guess, Trace, Wordle & Live Word Leaderboards',
    hindiNote: 'Wordle, Word Chain, Grid, Hangman, SpellBee aur live word boards.',
    examples: ['/chain', '/grid', '/carry', '/trace', '/gridboard'],
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'chain', 'wordchain', 'chainboard', 'grid', 'wordgrid', 'gridboard',
      'carry', 'carryboard', 'guess', 'guessboard', 'trace', 'traceboard',
      'wordle', 'hangman', 'wordhunt', 'spellbee', 'tps',
    ],
  },
  {
    id: 'games',
    title: '12. Arcade & Strategy Games',
    shortLabel: 'Arcade Games',
    emoji: '🎮',
    subtitle: 'TicTacToe, Mines, UNO, Realms, Court, Sets, Calco, Solar/Lunar & Leaderboards',
    hindiNote: 'TicTacToe, Mines, UNO, Chess, Blackjack aur strategy arcade games.',
    examples: ['/tictac', '/mines', '/uno', '/calco', '/court'],
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'tictac', 'tictactoe', 'mines', 'realms', 'realm', 'solar', 'lunar',
      'court', 'courtboard', 'sets', 'setsboard', 'calco', 'calcoboard',
      'uno', 'blackjack', 'chess', 'connect4', 'gamestats', 'gameleaderboard',
    ],
  },
  {
    id: 'quiz',
    title: '13. Cricket & Quiz Arena',
    shortLabel: 'Cricket & Quiz',
    emoji: '🏏',
    subtitle: 'Interactive Cricket (/cric), Quizzes, Trivia, Test Series PDF & Arena Boards',
    hindiNote: 'Super Over Cricket, Gemini AI Quiz, Trivia aur practice mock tests.',
    examples: ['/cric', '/quiz', '/trivia', '/quizboard', '/triviaboard'],
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'cric', 'cricket', 'quiz', 'trivia', 'quizboard', 'triviaboard',
      'create', 'done', 'cancel', 'myquizzes', 'aiquiz', 'testseries', 'mocktest',
    ],
  },
  {
    id: 'rewards',
    title: '14. Rewards, Tasks & Pets',
    shortLabel: 'Rewards',
    emoji: '🎁',
    subtitle: 'Daily claims, Task missions, streaks, badges, XP vault & virtual Pets',
    hindiNote: 'Roz free rewards, daily missions, streaks, achievements aur virtual pet care.',
    examples: ['/claim', '/task', '/dailyreward', '/pet'],
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'claim', 'task', 'dailyreward', 'dailybonus', 'rewards', 'myprogress',
      'streak', 'streakfreeze', 'missions', 'dailymission', 'weeklychest',
      'achievements', 'badges', 'trophies', 'xpvault', 'inventory', 'pet', 'garden',
    ],
  },
  {
    id: 'messagetools',
    title: '15. Message Tools & Polls',
    shortLabel: 'Msg Tools',
    emoji: '💬',
    subtitle: 'Polls, whispers, shared notes, filters, auto-replies, translate & summaries',
    hindiNote: 'Group polls, secret whispers, shared notes, auto-replies aur translation tools.',
    examples: ['/quickpoll', '/whisper @user hi', '/filter', '/quote'],
    defaultPermission: 'All Members / Admin for filters',
    candidateCommands: [
      'quickpoll', 'pollvote', 'groupvote', 'whisper', 'whisperhelp',
      'get', 'groupnotes', 'filter', 'filters', 'autoreply',
      'addkeyword', 'delkeyword', 'keywords', 'replyinfo', 'msginfo',
      'translate', 'summarize', 'quote', 'qr',
    ],
  },
  {
    id: 'media',
    title: '16. Media & Stickers',
    shortLabel: 'Media',
    emoji: '🎨',
    subtitle: 'Quotly /q cards, photo stickers (/stick, /kang) & media API status notices',
    hindiNote: 'Quote cards (/q), photo-to-sticker aur PicWork studio tools (Music disabled hai).',
    disabledNotice: 'Working now: /q, /stick, /sticker, /kang. Unconfigured external APIs: /gif, /clips, /memes, /ly, /lyrics. Music (/song) was disabled by owner.',
    examples: ['/q', '/q red', '/qrand', '/qtop', '/qsettings', '/qs', '/stick', '/kang'],
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'q', 'qrate', 'qrand', 'qtop', 'qfind', 'qsettings', 'qs', 'qd', 'qpos',
      'stick', 'sticker', 'kang', 'imgtosticker', 'picwork', 'photostudio',
      'ly', 'lyrics', 'gif', 'clips', 'memes', 'song',
    ],
  },
  {
    id: 'referral',
    title: '17. Referral & Group Promotion',
    shortLabel: 'Referrals',
    emoji: '🤝',
    subtitle: 'Anti-fraud referral links, leaderboards & /done Group Promotion Requests',
    hindiNote: 'Friends ya groups refer karke coins/XP earn karein aur promotion stats dekhein.',
    examples: ['/referral', '/myreferrals', '/referralhelp', '/done'],
    defaultPermission: 'All Members / Admin Review',
    candidateCommands: [
      'referral', 'myreferral', 'myreferrals', 'referralleaderboard', 'topreferrals',
      'referralhelp', 'refer', 'refstats', 'topreferrers',
      'done', 'promotionstatus', 'promotionrules',
    ],
  },
  {
    id: 'statistics',
    title: '18. Statistics & Analytics',
    shortLabel: 'Statistics',
    emoji: '📊',
    subtitle: 'Group health, growth trends, activity reports, insights & milestones',
    hindiNote: 'Group health, growth analytics, daily activity aur Anime Wrapped reports.',
    examples: ['/stats', '/groupstats', '/grouphealth', '/growth'],
    defaultPermission: 'All Members (Free)',
    candidateCommands: [
      'stats', 'groupstats', 'grouphealth', 'groupactivity', 'groupgrowth',
      'groupinsights', 'groupmilestones', 'activeusers', 'growth', 'dailyactivity',
      'weeklyactivity', 'monthlyactivity', 'topchatters', 'messagecount',
      'analytics', 'dailyreport', 'weeklyreport', 'monthlyreport', 'healthcenter',
    ],
  },
  {
    id: 'premium',
    title: '19. Utilities, Switch & AI',
    shortLabel: 'Utilities & AI',
    emoji: '💎',
    subtitle: 'Focus timer, display /switch, fonts, mmf, age, Gemini AI Studio & VIP info',
    hindiNote: 'Gemini AI chat/summary, Focus timer, fonts aur VIP membership options.',
    examples: ['/focus 25m', '/switch', '/font text', '/ai hello'],
    defaultPermission: 'All Members (Core Free)',
    candidateCommands: [
      'switch', 'focus', 'age', 'mmf', 'font', 'report',
      'ai', 'aihelp', 'aiassistant', 'aisummary', 'aiinsights', 'aigroupreport',
      'image', 'plans', 'stars', 'free', 'premium', 'mystatus',
    ],
  },
  {
    id: 'owner',
    title: '20. Owner Tools',
    shortLabel: 'Owner Tools',
    emoji: '👑',
    subtitle: 'Owner growth panel, broadcasts, auto-promo, backups, clones & system health',
    hindiNote: 'Sirf Bot Owner aur Authorized Admins ke liye broadcast, auto-promo aur system tools.',
    examples: ['/growthpanel', '/ownerpanel', '/promostatus', '/systemhealth'],
    defaultPermission: 'Bot Owner / Admin Only',
    restrictedTo: 'owner_or_admin',
    candidateCommands: [
      'growthpanel', 'growthsettings', 'ownerpanel', 'adminpanel', 'commandstats',
      'featurestatus', 'broadcast', 'gbroadcast', 'cbroadcast', 'promoon', 'promooff',
      'promostatus', 'promonow', 'promocampaigns', 'promosettings', 'maintenance',
      'backup', 'logs', 'systemhealth', 'databasehealth', 'addbot', 'mybots',
      'groupremove', 'groupblock', 'groupunblock',
    ],
  },
];

export function getAnimeCategoryIndexById(id: string): number {
  const idx = ANIME_HELP_CATEGORIES.findIndex((c) => c.id === id);
  return idx >= 0 ? idx : 0;
}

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
      'secsettings', 'mute', 'unmute', 'ban', 'unban', 'kick', 'warn', 'warnlimit', 'warnings',
      'resetwarn', 'resetwarns', 'purge', 'pin', 'unpin', 'lock', 'unlock',
      'nightmode', 'fsub', 'banstickerset', 'banemojiset', 'emojiprotect',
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
      '2fa', 'add2fa', '2faqr', 'otp', '2fakeys', 'share2fa', 'revoke2fa', '2fadel',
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
      'recurring', 'addrecurring', 'delrecurring', 'togglerecurring',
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
  return 'All Members';
}

function chatScopeLabel(spec: BotCommandSpec | undefined): string {
  if (!spec) return 'Private & Group';
  const inUser = Boolean(spec.showInUserMenu);
  const inGroup = Boolean(spec.showInGroupMenu || spec.showInGroupAdminMenu);
  if (spec.access === 'group_admin') return 'Group only';
  if (inUser && inGroup) return 'Private & Group';
  if (inGroup && !inUser) return 'Group only';
  if (inUser && !inGroup) return 'Private & Group';
  if (spec.access === 'admin') return 'Private / Owner';
  return 'Private & Group';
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
    [/^(basic|quickstart|guide|start|intro|pulse|handbook)$/i, 'basic'],
    [/^(rank|ranking|rankings|leaderboard|top|battle|battles|wrapped)$/i, 'rankings'],
    [/^(aura|shard|shards|auraboard)$/i, 'aura'],
    [/^(mod|moderation|ban|mute|warn|kick|warns|dban|unban|unmute|unwarn)$/i, 'moderation'],
    [/^(admin|admins|admintools|promote|demote|purge|pin|tag|tagall|addmod|tmod)$/i, 'admintools'],
    [/^(protect|protection|antispam|antiflood|badwords|blocklist|security|lock|bioprotection)$/i, 'protection'],
    [/^(group|groups|groupmgmt|groupconfig|settings|welcome|rules|config)$/i, 'groupmgmt'],
    [/^(member|members|profile|profiles|user|level|progress|privacy)$/i, 'members'],
    [/^(social|hug|slap|roast|ship|bond|memo|afk)$/i, 'social'],
    [/^(economy|wallet|bal|balance|coins|shop|duel|duels|steal|rob)$/i, 'economy'],
    [/^(wordgame|wordgames|word|words|chain|grid|carry|guess|trace|wordle|hangman)$/i, 'wordgames'],
    [/^(game|games|arena|arcade|tictac|mines|uno|chess|realms)$/i, 'games'],
    [/^(quiz|quizzes|trivia|cricket|cric|testseries|mocktest|aiquiz)$/i, 'quiz'],
    [/^(reward|rewards|achievements|badges|streak|missions|task|claim|xp|pet|garden)$/i, 'rewards'],
    [/^(msg|message|messages|messagetools|poll|polls|whisper|filter|filters|notes|translate)$/i, 'messagetools'],
    [/^(media|sticker|stickers|quotly|gif|memes|music|song|songs|audio|play)$/i, 'media'],
    [/^(refer|referral|referrals|promotion|done|promoapproval)$/i, 'referral'],
    [/^(stat|stats|statistics|analytics|health|growth|reports)$/i, 'statistics'],
    [/^(premium|vip|plans|stars|ai|assistant|promo|photo|utilities|utility|focus|switch)$/i, 'premium'],
    [/^(owner|ownertools|dev|broadcast|backup|clones|growthpanel)$/i, 'owner'],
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
 * Paginated 20-Category Help Overview (/help, /category)
 */
export function buildAnimeHelpOverview(params: {
  botUsername: string | null;
  isOwnerOrAdmin: boolean;
  overviewPage?: number;
}): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const totalOverviewPages = 2;
  const page = Math.max(1, Math.min(totalOverviewPages, params.overviewPage || 1));
  const perPage = 10;
  const startIdx = (page - 1) * perPage;
  const pageCats = ANIME_HELP_CATEGORIES.slice(startIdx, startIdx + perPage);

  const items = pageCats.map((cat) => {
    const count = resolveCategoryCommands(cat).length;
    const lock =
      cat.restrictedTo === 'owner_or_admin' && !params.isOwnerOrAdmin
        ? ' 🔒'
        : cat.restrictedTo === 'group_admin'
        ? ' 🛡️'
        : '';
    return {
      label: `${cat.emoji} ${cat.title}${lock} (${count})`,
      description: cat.subtitle,
    };
  });

  const text = AnimeHelpMenu({
    title: 'KRISH Help Center (20 Categories)',
    subtitle: `Bot: ${params.botUsername ? `@${params.botUsername}` : '@cchatfightbot'} · ${ALL_BOT_COMMAND_NAMES.size} verified commands · Page ${page}/${totalOverviewPages}`,
    totalCommands: ALL_BOT_COMMAND_NAMES.size,
    pageLabel: `CATEGORIES ${startIdx + 1}–${startIdx + pageCats.length} / 20`,
    items,
    footer: 'Tap any category below · Use Next/Prev to browse all 20 categories',
  });

  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < pageCats.length; i += 2) {
    const pair = pageCats.slice(i, i + 2);
    rows.push(
      pair.map((cat, j) => ({
        text: `${cat.emoji} ${cat.shortLabel}`,
        callback_data: `ahelp:cat:${startIdx + i + j}:1`,
      }))
    );
  }
  const prevOverviewPage = page === 1 ? 2 : 1;
  const nextOverviewPage = page === 2 ? 1 : 2;
  rows.push([
    { text: '⏮', callback_data: 'ahelp:home:1' },
    { text: `◀ Page ${prevOverviewPage}`, callback_data: `ahelp:home:${prevOverviewPage}` },
    { text: `📂 ${page}/2`, callback_data: `ahelp:noop:ov:${page}` },
    { text: `Page ${nextOverviewPage} ▶`, callback_data: `ahelp:home:${nextOverviewPage}` },
    { text: '⏭', callback_data: 'ahelp:home:2' },
  ]);
  rows.push([
    { text: '📖 Quick Guide', callback_data: 'ux:guide:1' },
    { text: `📚 All ${ALL_BOT_COMMAND_NAMES.size} Commands`, callback_data: 'allcmd:1' },
  ]);

  const replyMarkup = AnimeInlineKeyboard(rows, {
    homeCallback: 'home:main',
    refreshCallback: `ahelp:home:${page}`,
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
  const pageSize = 6;
  const totalPages = Math.max(1, Math.ceil(cmds.length / pageSize));
  const safePage = Math.max(1, Math.min(totalPages, params.page));
  const slice = cmds.slice((safePage - 1) * pageSize, safePage * pageSize);

  const cmdLines =
    cmds.length === 0
      ? [
          `│ ⚠️ <b>${escapeReplyHtml(cat.disabledNotice || 'No active commands are currently registered in this category.')}</b>`,
        ]
      : slice.map((spec) => {
          const usage = escapeReplyHtml(spec.usage || `/${spec.command}`);
          const perm = escapeReplyHtml(permissionLabel(spec, cat.defaultPermission));
          const scope = escapeReplyHtml(chatScopeLabel(spec));
          const apiBadge = UNAVAILABLE_API_COMMANDS.has(spec.command)
            ? ' <i>[API/Config Required]</i>'
            : '';
          return [
            `│ ✧ <code>/${escapeReplyHtml(spec.command)}</code>${apiBadge} — ${escapeReplyHtml(spec.description)}`,
            `│   <i>Where:</i> <b>${scope}</b> · <i>Perm:</i> <b>${perm}</b> · <i>Ex:</i> <code>${usage}</code>`,
          ].join('\n');
        });

  const text = [
    '<blockquote>',
    `╭━━━〔 ୨୧ ${escapeReplyHtml(cat.title.toUpperCase())} ୨୧ 〕━━━╮`,
    `${cat.emoji} <b>${escapeReplyHtml(cat.subtitle)}</b>`,
    ...(cat.hindiNote ? [`♡ <i>${escapeReplyHtml(cat.hindiNote)}</i>`] : []),
    `✧ Page <b>${safePage}/${totalPages}</b> · Verified Commands: <b>${cmds.length}</b> · Default: <b>${escapeReplyHtml(cat.defaultPermission)}</b>`,
    ...(cat.disabledNotice ? [`ℹ️ <i>${escapeReplyHtml(cat.disabledNotice)}</i>`] : []),
    ...(cat.restrictedTo === 'owner_or_admin' && !params.isOwnerOrAdmin
      ? ['🔒 <i>Bot Owner / Authorized Admin required to run these commands.</i>']
      : []),
    ...(cat.examples && cat.examples.length > 0
      ? [`💡 <b>Quick Examples:</b> ${cat.examples.map((ex) => `<code>${escapeReplyHtml(ex)}</code>`).join(' · ')}`]
      : []),
    '',
    '╭─〔 ✧ <b>COMMANDS</b> ✧ 〕',
    ...cmdLines,
    '╰──────────────',
    '',
    KAWAII_FOOTER,
    '</blockquote>',
  ].join('\n');

  const prevCatIdx = (safeIdx - 1 + ANIME_HELP_CATEGORIES.length) % ANIME_HELP_CATEGORIES.length;
  const nextCatIdx = (safeIdx + 1) % ANIME_HELP_CATEGORIES.length;
  const prevCb =
    safePage > 1
      ? `ahelp:cat:${safeIdx}:${safePage - 1}`
      : `ahelp:cat:${prevCatIdx}:1`;
  const nextCb =
    safePage < totalPages
      ? `ahelp:cat:${safeIdx}:${safePage + 1}`
      : `ahelp:cat:${nextCatIdx}:1`;

  const replyMarkup = AnimeInlineKeyboard(
    [
      [
        { text: '📖 Quick Guide', callback_data: 'ux:guide:1' },
        { text: '📚 All Commands', callback_data: 'allcmd:1' },
      ],
    ],
    {
      ...(totalPages > 1 ? { first: { text: '⏮', callbackData: `ahelp:cat:${safeIdx}:1` } } : {}),
      prev: { text: safePage > 1 ? `◀ ${safePage - 1}` : '◀ Prev Cat', callbackData: prevCb },
      pageInfo: { text: `${safePage}/${totalPages}`, callbackData: `ahelp:noop:cat:${safeIdx}:${safePage}` },
      next: { text: safePage < totalPages ? `${safePage + 1} ▶` : 'Next Cat ▶', callbackData: nextCb },
      ...(totalPages > 1 ? { last: { text: '⏭', callbackData: `ahelp:cat:${safeIdx}:${totalPages}` } } : {}),
      backCallback: safeIdx >= 10 ? 'ahelp:home:2' : 'ahelp:home:1',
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
        { text: '🌸 20 Help Categories', callback_data: 'ahelp:home:1' },
        { text: '📖 Quick Guide', callback_data: 'ux:guide:1' },
      ],
    ],
    {
      first: { text: '⏮ 1', callbackData: 'allcmd:1' },
      prev: { text: `◀ ${prevPage}`, callbackData: `allcmd:${prevPage}` },
      pageInfo: { text: `📄 ${currentPage}/${totalPages}`, callbackData: `allcmd:noop:${currentPage}` },
      next: { text: `${nextPage} ▶`, callbackData: `allcmd:${nextPage}` },
      last: { text: `${totalPages} ⏭`, callbackData: `allcmd:${totalPages}` },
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
    { text: '🌸 20 Help Categories', callback_data: 'ahelp:home:1' },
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
    const scope = escapeReplyHtml(chatScopeLabel(spec));
    return [
      `✧ <code>/${escapeReplyHtml(spec.command)}</code> — ${escapeReplyHtml(spec.description)}`,
      `  Where: <b>${scope}</b> · Perm: <b>${perm}</b> · Ex: <code>${usage}</code>`,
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

  const pagerRow: Array<{ text: string; callback_data: string }> = [
    ...(totalPages > 1 ? [{ text: '⏮', callback_data: `dir:cat:${safeCatIdx}:1` }] : []),
    {
      text: safePage > 1 ? '♡ Prev' : '♡ Prev Cat',
      callback_data: prevTarget,
    },
    {
      text: `${safePage}/${totalPages}`,
      callback_data: `dir:noop:${safeCatIdx}:${safePage}`,
    },
    {
      text: safePage < totalPages ? 'Next ✧' : 'Next Cat ✧',
      callback_data: nextTarget,
    },
    ...(totalPages > 1 ? [{ text: '⏭', callback_data: `dir:cat:${safeCatIdx}:${totalPages}` }] : []),
  ];

  const replyMarkup = {
    inline_keyboard: [
      pagerRow,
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
  chatId?: string | number;
  messageId?: number;
  inlineMessageId?: string;
  text: string;
  replyMarkup?: { inline_keyboard: Array<Array<Record<string, unknown>>> };
}): Promise<void> {
  if (params.inlineMessageId) {
    await editTelegramMessageText({
      inlineMessageId: params.inlineMessageId,
      parseMode: 'HTML',
      text: params.text,
      replyMarkup: params.replyMarkup,
    });
    return;
  }
  if (params.chatId === undefined) return;
  if (!params.messageId || params.messageId <= 0) {
    await sendTelegramMessage({
      chatId: params.chatId,
      parseMode: 'HTML',
      text: params.text,
      replyMarkup: params.replyMarkup,
    });
    return;
  }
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
  if (prev && now - prev < 200) {
    return true;
  }
  recentCallbackClicks.set(key, now);
  return false;
}

export async function handleDirectoryAndKawaiiCallback(
  callback: TelegramCallbackQuery,
  botUsername: string | null
): Promise<{ handled: boolean; reason: string }> {
  let data = (callback.data || '').trim();
  if (
    !data.startsWith('dir:') &&
    !data.startsWith('kui:') &&
    !data.startsWith('home:') &&
    !data.startsWith('ahelp:') &&
    !data.startsWith('allcmd:')
  ) {
    return { handled: false, reason: 'not_directory_or_kawaii_callback' };
  }

  const chatId = callback.message?.chat.id ?? callback.from?.id;
  const messageId = callback.message?.message_id;
  const inlineMessageId = callback.inline_message_id;
  const chatType = callback.message?.chat.type || 'private';
  const isGroup = chatType === 'group' || chatType === 'supergroup';

  if (chatId === undefined && !inlineMessageId) {
    await answerTelegramCallbackQuery(callback.id, 'Could not locate chat context.', false).catch(() => {});
    return { handled: true, reason: 'missing_callback_chat' };
  }

  if (isDuplicateRapidClick(callback.from.id, messageId ?? 0, data)) {
    await answerTelegramCallbackQuery(callback.id, 'Already updating ✧', false).catch(() => {});
    return { handled: true, reason: 'duplicate_click_debounced' };
  }

  try {
    if (data === 'kui:back') {
      const popped =
        chatId !== undefined && messageId
          ? await popMenuSessionHistory({ chatId, messageId, fallbackRoute: 'home:main' })
          : 'home:main';
      data =
        popped.startsWith('dir:') ||
        popped.startsWith('kui:') ||
        popped.startsWith('home:') ||
        popped.startsWith('ahelp:') ||
        popped.startsWith('allcmd:')
          ? popped
          : 'home:main';
    }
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
        inlineMessageId,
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
        inlineMessageId,
        text: rankCard,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '🏆 Full Leaderboard', callback_data: 'lb:a:10:1:' },
              { text: '♡ My Profile', callback_data: 'kui:profile' },
            ],
            [
              { text: '🌸 Ranking Commands', callback_data: `ahelp:cat:${getAnimeCategoryIndexById('rankings')}:1` },
              { text: '⚔️ Competition Hub', callback_data: 'ux:competition' },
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
        inlineMessageId,
        text: profileCard,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '🌸 Achievements', callback_data: 'home:achievements' },
              { text: '👤 Member Commands', callback_data: `ahelp:cat:${getAnimeCategoryIndexById('members')}:1` },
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
          '✧ <b>Word Games:</b> <code>/wordle</code> · <code>/chain</code> · <code>/grid</code> · <code>/hangman</code>',
          '✧ <b>Arcade:</b> <code>/tictac</code> · <code>/mines</code> · <code>/uno</code> · <code>/calco</code>',
          '✧ <b>Cricket &amp; Quiz:</b> <code>/cric</code> · <code>/quiz</code> · <code>/aiquiz</code>',
          '✧ <code>/gamehistory</code> — Your real match ledger &amp; PNG Game Card',
          `✧ User ID: <code>${uid}</code>`,
        ],
        nextAction: 'Run any game command above or browse full Game & Quiz categories below.',
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        inlineMessageId,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '🎮 Arcade Games', callback_data: `ahelp:cat:${getAnimeCategoryIndexById('games')}:1` },
              { text: '🔤 Word Games', callback_data: `ahelp:cat:${getAnimeCategoryIndexById('wordgames')}:1` },
            ],
            [
              { text: '🏏 Cricket & Quiz', callback_data: `ahelp:cat:${getAnimeCategoryIndexById('quiz')}:1` },
              { text: '🎁 Daily Rewards', callback_data: 'ux:rewards' },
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
        inlineMessageId,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '🎁 Reward Commands', callback_data: `ahelp:cat:${getAnimeCategoryIndexById('rewards')}:1` },
              { text: '💰 Economy & Duels', callback_data: `ahelp:cat:${getAnimeCategoryIndexById('economy')}:1` },
            ],
            [
              { text: '🏅 Achievements', callback_data: 'home:achievements' },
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
        inlineMessageId,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '🤖 AI Commands', callback_data: 'dir:cat:9:1' },
              { text: '📊 Statistics', callback_data: 'home:analytics' },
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
        inlineMessageId,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '🔍 Search & Utility', callback_data: 'dir:cat:11:1' },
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
        inlineMessageId,
        text,
        replyMarkup: AnimeInlineKeyboard(
          [
            [
              { text: '💎 Utilities & AI', callback_data: `ahelp:cat:${getAnimeCategoryIndexById('premium')}:1` },
              { text: '🤝 Referral & Promo', callback_data: `ahelp:cat:${getAnimeCategoryIndexById('referral')}:1` },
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
        inlineMessageId,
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
        inlineMessageId,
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
        inlineMessageId,
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, `${view.totalCommands} commands loaded 📚`);
      return { handled: true, reason: 'home_allcommands_viewed' };
    }

    if (data.startsWith('ahelp:noop:')) {
      const parts = data.split(':');
      if (parts[2] === 'ov') {
        const p = Math.max(1, Math.min(2, Number(parts[3] || '1') || 1));
        await answerTelegramCallbackQuery(callback.id, `Help Categories Page ${p}/2`);
      } else {
        const pg = parts[4] || '1';
        await answerTelegramCallbackQuery(callback.id, `Category Page ${pg}`);
      }
      return { handled: true, reason: 'ahelp_noop' };
    }

    if (data === 'home:help' || data === 'ahelp:home' || data.startsWith('ahelp:home:')) {
      const rawOvPage = data.startsWith('ahelp:home:') ? Number(data.split(':')[2] || '1') : 1;
      const safeOvPage = Math.max(1, Math.min(2, Number.isInteger(rawOvPage) ? rawOvPage : 1));
      const overview = buildAnimeHelpOverview({
        botUsername,
        isOwnerOrAdmin,
        overviewPage: safeOvPage,
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        inlineMessageId,
        text: overview.text,
        replyMarkup: overview.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, `Help Categories Page ${safeOvPage}/2 🆘`);
      return { handled: true, reason: `ahelp_home_p${safeOvPage}` };
    }

    if (data.startsWith('ahelp:cat:')) {
      const parts = data.split(':');
      const rawCat = parts[2] || '';
      const page = Number(parts[3] || '1');
      let catIdx = Number(rawCat);
      if (!Number.isInteger(catIdx) || catIdx < 0 || catIdx >= ANIME_HELP_CATEGORIES.length) {
        catIdx = ANIME_HELP_CATEGORIES.findIndex((c) => c.id === rawCat);
      }
      if (catIdx < 0 || catIdx >= ANIME_HELP_CATEGORIES.length) {
        const rec = buildMenuRefreshRecoveryPayload('Category updated — please choose from the refreshed menu.');
        await renderPanelOrFallback({ chatId, messageId, inlineMessageId, text: rec.text, replyMarkup: rec.replyMarkup });
        await answerTelegramCallbackQuery(callback.id, 'Your menu needs refreshing.', false);
        return { handled: true, reason: 'ahelp_category_recovered' };
      }
      const view = buildAnimeCategoryPage({
        catIndex: catIdx,
        page: Number.isInteger(page) && page >= 1 ? page : 1,
        isOwnerOrAdmin,
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        inlineMessageId,
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, `${ANIME_HELP_CATEGORIES[catIdx].shortLabel} suite ✧`);
      return { handled: true, reason: `ahelp_cat_${ANIME_HELP_CATEGORIES[catIdx].id}` };
    }

    if (data.startsWith('allcmd:noop:')) {
      const p = data.split(':')[2] || '1';
      await answerTelegramCallbackQuery(callback.id, `Page ${p}`);
      return { handled: true, reason: 'allcmd_noop' };
    }

    if (data.startsWith('allcmd:')) {
      const page = Number(data.split(':')[1] || '1');
      const view = buildAllCommandsPage(Number.isInteger(page) && page >= 1 ? page : 1);
      await renderPanelOrFallback({
        chatId,
        messageId,
        inlineMessageId,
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
      if (isGroup && chatId !== undefined && messageId) {
        const session = await getMenuSession(chatId, messageId);
        if (session && session.ownerUserId !== String(callback.from.id) && !isOwnerOrAdmin) {
          const tgPerm = await isTelegramChatAdministrator(chatId, callback.from.id).catch(() => ({ isAdmin: false }));
          if (!tgPerm.isAdmin) {
            await answerTelegramCallbackQuery(
              callback.id,
              'Only the menu creator or an admin can close this menu.',
              true
            );
            return { handled: true, reason: 'kui_close_denied' };
          }
        }
      }
      if (chatId !== undefined && messageId) {
        const del = await deleteTelegramMessage({ chatId, messageId });
        await deleteMenuSession(chatId, messageId).catch(() => {});
        if (!del.ok) {
          await renderPanelOrFallback({
            chatId,
            messageId,
            inlineMessageId,
            text: formatKawaiiCard({
              theme: 'help',
              title: 'Panel Closed',
              statusBadge: 'CLOSED',
              lines: ['Run /start or /help anytime to reopen this menu.'],
            }),
          }).catch(() => {});
        }
      } else {
        const rec = buildMenuRefreshRecoveryPayload('Panel closed. Tap Main Menu anytime.');
        await renderPanelOrFallback({ chatId, messageId, inlineMessageId, text: rec.text, replyMarkup: rec.replyMarkup });
      }
      await answerTelegramCallbackQuery(callback.id, 'Menu closed ♡');
      return { handled: true, reason: 'kui_closed' };
    }

    if (data === 'kui:profile') {
      const profileCard = await buildRealKawaiiProfileCard({
        targetUser: callback.from,
        chatId: chatId!,
        isGroup,
      });
      await renderPanelOrFallback({
        chatId,
        messageId,
        inlineMessageId,
        text: profileCard,
        replyMarkup: {
          inline_keyboard: [
            [
              { text: '✧ Group Ranking', callback_data: 'kui:grprank' },
              { text: '📚 20 Categories', callback_data: 'ahelp:home:1' },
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
        inlineMessageId,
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
          inlineMessageId,
          text,
          replyMarkup: AnimeInlineKeyboard(
            [
              [
                { text: '🏰 Group Mgmt Commands', callback_data: `ahelp:cat:${getAnimeCategoryIndexById('groupmgmt')}:1` },
                { text: '👤 My Profile', callback_data: 'kui:profile' },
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
        const tgPerm = await isTelegramChatAdministrator(chatId!, callback.from.id);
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
        inlineMessageId,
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
        inlineMessageId,
        text: overview.text,
        replyMarkup: overview.replyMarkup,
      });
      await answerTelegramCallbackQuery(callback.id, '16 Command Categories loaded ♡');
      return { handled: true, reason: 'dir_home_viewed' };
    }

    if (data.startsWith('dir:noop:')) {
      const parts = data.split(':');
      const pg = parts[3] || '1';
      await answerTelegramCallbackQuery(callback.id, `Page ${pg}`);
      return { handled: true, reason: 'dir_noop' };
    }

    if (data.startsWith('dir:cat:')) {
      const parts = data.split(':');
      const rawCat = parts[2] || '';
      const page = Number(parts[3] || '1');
      let catIdx = Number(rawCat);
      if (!Number.isInteger(catIdx) || catIdx < 0 || catIdx >= DIRECTORY_CATEGORIES.length) {
        catIdx = DIRECTORY_CATEGORIES.findIndex((c) => c.id === rawCat);
      }
      if (catIdx < 0 || catIdx >= DIRECTORY_CATEGORIES.length) {
        const rec = buildMenuRefreshRecoveryPayload('Directory section updated — tap Refresh Menu below.');
        await renderPanelOrFallback({ chatId, messageId, inlineMessageId, text: rec.text, replyMarkup: rec.replyMarkup });
        await answerTelegramCallbackQuery(callback.id, 'Your menu needs refreshing.', false);
        return { handled: true, reason: 'dir_category_recovered' };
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
        inlineMessageId,
        text: view.text,
        replyMarkup: view.replyMarkup,
      });
      return { handled: true, reason: `dir_cat_${targetCat.id}` };
    }

    const recovery = buildMenuRefreshRecoveryPayload('Menu updated — tap Refresh Menu or Main Menu below.');
    await renderPanelOrFallback({
      chatId,
      messageId,
      inlineMessageId,
      text: recovery.text,
      replyMarkup: recovery.replyMarkup,
    });
    await answerTelegramCallbackQuery(callback.id, 'Your menu needs refreshing.', false);
    return { handled: true, reason: 'dir_unrecognized_recovered' };
  } catch (err) {
    console.error('[KawaiiDirectory] Callback error:', err instanceof Error ? err.stack || err.message : err);
    const recovery = buildMenuRefreshRecoveryPayload();
    await answerTelegramCallbackQuery(callback.id, 'Your menu needs refreshing.', false).catch(() => {});
    await renderPanelOrFallback({
      chatId,
      messageId,
      inlineMessageId,
      text: recovery.text,
      replyMarkup: recovery.replyMarkup,
    }).catch(() => {});
    return { handled: true, reason: 'dir_callback_error_recovered' };
  }
}
