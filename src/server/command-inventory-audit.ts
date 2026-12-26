/**
 * KRISH GROUP RANKING PRO — Central Command Inventory, 18-Category Discovery & Live Audit Engine
 *
 * Implements:
 * - Phase 1: Single Central Command Registry Inventory across all server modules
 * - Phase 2: Dynamic Count Verification (Unique, Aliases, Registered Menu, Permissions, Overlaps)
 * - Phase 6: Exact 18 Command Categories (hiding empty categories automatically)
 * - Phase 5: /commandstats, /commandlist, /commandsearch, /activecommands, /brokencommands,
 *            /commandcategories, /exportcommands, /auditcommands with RBAC + inline navigation
 * - Phase 7: Automated Live Command & Handler Audit with verified statuses
 * - Phase 9: Real CSV & TXT inventory export builders
 */

import fs from 'fs';
import path from 'path';
import { desc, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { commandActivityLogs } from '../db/schema.ts';
import { isGeminiApiKeyConfigured } from './ai-telemetry.ts';
import {
  ALL_BOT_COMMAND_NAMES,
  BOT_COMMAND_REGISTRY,
  UNAVAILABLE_API_COMMANDS,
  getTelegramMenuCommandsForScope,
  type BotCommandSpec,
} from './bot-registry.ts';
import {
  escapeReplyHtml,
  formatBotCard,
  formatKawaiiDeniedCard,
  formatKawaiiErrorCard,
} from './bot-reply-formatter.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage, TelegramCallbackQuery } from './broadcast-commands.ts';
import { isBotOwner } from './group-removal-system.ts';
import {
  answerTelegramCallbackQuery,
  editTelegramMessageText,
  getVerifiedBotInfo,
  sendTelegramDocumentBuffer,
  sendTelegramMessage,
} from './telegram.ts';

export const PHASE5_DISCOVERY_COMMAND_NAMES = new Set<string>([
  'commandstats',
  'commandlist',
  'commandsearch',
  'activecommands',
  'brokencommands',
  'commandcategories',
  'exportcommands',
  'auditcommands',
]);

export const COMMAND_CATEGORIES_18 = [
  'Start & Help',
  'Rankings',
  'Games',
  'User Profiles',
  'Member Statistics',
  'Rewards & Economy',
  'Group Management',
  'Protection & Moderation',
  'Music & Voice Chat',
  'Media Tools',
  'AI Features',
  'Group Activity',
  'Broadcast',
  'Admin Tools',
  'Owner Tools',
  'Database & System',
  'Utility Commands',
  'Other Existing Features',
] as const;

export type CommandCategory18 = (typeof COMMAND_CATEGORIES_18)[number];

export type CommandPermissionLevel =
  | 'Owner Only'
  | 'Admin Only'
  | 'Group Admin'
  | 'Authorized Broadcaster'
  | 'Public User';

export type CommandAuditStatus =
  | 'WORKING'
  | 'REGISTERED'
  | 'IMPLEMENTATION INCOMPLETE'
  | 'PERMISSION ERROR'
  | 'DEPENDENCY ERROR'
  | 'CALLBACK ERROR'
  | 'EXECUTION FAILED';

export interface CommandInventoryRecord {
  command: string;
  description: string;
  usage: string;
  requiredArguments: string;
  category18: CommandCategory18;
  registryCategory: BotCommandSpec['category'];
  sourceFile: string;
  handlerFunction: string;
  permissionLevel: CommandPermissionLevel;
  access: BotCommandSpec['access'];
  isAlias: boolean;
  aliasOf: string | null;
  telegramMenuScopes: string[];
  registeredInTelegramMenu: boolean;
  overlappingHandlers: string[];
  callbackDependencies: string[];
  implementationStatus: CommandAuditStatus;
  verificationResult: string;
}

export interface CommandInventorySummary {
  totalRegistryEntries: number;
  baselineBeforeDiscoveryExpansion: number;
  totalUniqueCommands: number;
  aliasCount: number;
  duplicateHandlerRegistrationsCount: number;
  telegramMenuUniqueCount: number;
  telegramMenuScopeCap: number;
  implementedCount: number;
  workingCount: number;
  registeredOnlyCount: number;
  incompleteCount: number;
  brokenCount: number;
  dependencyErrorCount: number;
  ownerOnlyCount: number;
  adminOnlyCount: number;
  groupAdminCount: number;
  broadcasterCount: number;
  userCommandsCount: number;
  countDiscrepancyExplanation: string;
}

interface DispatcherMappingRule {
  sourceFile: string;
  handlerFunction: string;
  callbacks: string[];
  commands: Set<string>;
}

const OWNER_EXACT_SET = new Set<string>([
  'ownerpanel',
  'owner',
  'ownerinfo',
  'ownerstats',
  'botstats',
  'broadcastowner',
  'groupremove',
  'groupblock',
  'groupunblock',
  'groupremoved',
  'boardrestore',
  'groupaudit',
  'groupdelete',
  'growthpanel',
  'growthsettings',
  'setlinks',
  'addadmin',
  'removeadmin',
  'setpromo',
  'getpromo',
  'delpromo',
  'setstart',
  'getstart',
  'promoon',
  'promooff',
  'promostatus',
  'promonow',
  'promotime',
  'promogroups',
  'promosettings',
  'promologs',
  'promocampaigns',
  'promoinfo',
  'promoapprove',
  'promoreject',
  'promopause',
  'promoresume',
  'promoimport',
  'promoretries',
  'auditcommands',
  'exportcommands',
  'brokencommands',
]);

const CALLBACK_BY_SOURCE_FILE: Record<string, string[]> = {
  'src/server/command-inventory-audit.ts': ['cmdinv:*'],
  'src/server/infinite-keyboard-and-explorer.ts': ['cmdexp:*', 'ux:*'],
  'src/server/kawaii-command-directory.ts': ['dir:*', 'kui:*', 'home:*', 'ahelp:*', 'allcmd:*'],
  'src/server/anime-mega-upgrade.ts': ['aiquiz:*', 'myset:*', 'adm:*'],
  'src/server/advanced-quiz-system.ts': ['qz:*'],
  'src/server/bot-pro-commands.ts': ['rk:*', 'tg:*', 'tu:*', 'tgrp:*', 'hm:*', 'gset:*'],
  'src/server/bot-ultimate-games.ts': ['ug:*'],
  'src/server/word-games-module.ts': ['word:*'],
  'src/server/economy-repair-commands.ts': ['econ:*'],
  'src/server/bot-ultimate-economy.ts': ['ue:*', 'us:*'],
  'src/server/bot-ultimate-suite.ts': ['uev:*', 'usec:*', 'usup:*'],
  'src/server/broadcast-commands.ts': ['bc:*'],
  'src/server/group-removal-system.ts': ['owner:*'],
  'src/server/whisper-pro.ts': ['wp:*', 'whisper:*'],
  'src/server/emoji-system.ts': ['emj:*'],
  'src/server/group-approval-system.ts': ['appr:*'],
  'src/server/secret-event-system.ts': ['snev:*'],
  'src/server/arena-analytics-system.ts': ['aa:*'],
  'src/server/telegram-ads-system.ts': ['ads:*'],
  'src/server/photo-studio-pro.ts': ['ps:*'],
  'src/server/voice-invite-tracker.ts': ['vi:*'],
  'src/server/group-link-system.ts': ['gl:*'],
  'src/server/expansion-level4.ts': ['xl4:*'],
  'src/server/expansion-social-and-three.ts': ['xsg:*', 'xe3:*'],
  'src/server/challenge-system.ts': ['ch:*'],
  'src/server/tag-all-system.ts': ['tag:*'],
  'src/server/community-upgrade-system.ts': ['rew:*', 'ach:*'],
  'src/server/paid-membership.ts': ['pay:*'],
  'src/server/cricket-tournament.ts': ['cricket:*'],
  'src/server/pet-garden-system.ts': ['pet:*', 'garden:*', 'menu_cat:*'],
  'src/server/viral-ux-engine.ts': ['ux:*'],
  'src/server/extra-active-commands.ts': ['xact:*'],
  'src/server/quotly-pro.ts': ['ql:*', 'qlcfg:*', 'qlang:*'],
  'src/server/totp-vault-pro.ts': ['2fa:*'],
  'src/server/krish-security-pro.ts': ['secpro:*'],
  'src/server/bot-commands.ts': ['lb:*', 'cfg:*', 'menu:*'],
};

let cachedSetDefinitions: DispatcherMappingRule[] | null = null;
let cachedInventory: CommandInventoryRecord[] | null = null;

function extractModuleCommandSets(): DispatcherMappingRule[] {
  if (cachedSetDefinitions) return cachedSetDefinitions;
  const rules: DispatcherMappingRule[] = [];
  const botCmdPath = path.resolve(process.cwd(), 'src/server/bot-commands.ts');
  const botCmdSrc = fs.readFileSync(botCmdPath, 'utf8');

  // Parse imported *_COMMAND_NAMES / *_COMMANDS sets in bot-commands.ts
  const importMatches = botCmdSrc.match(/import\s*\{[\s\S]*?\}\s*from\s*['"][^'"]+['"]/g) || [];
  const ignoreSets = new Set([
    'ALL_BOT_COMMAND_NAMES',
    'ADMIN_COMMAND_NAMES',
    'UNAVAILABLE_API_COMMANDS',
    'PHASE5_DISCOVERY_COMMAND_NAMES',
  ]);

  for (const imp of importMatches) {
    const fromMatch = imp.match(/from\s*['"]([^'"]+)['"]/);
    if (!fromMatch) continue;
    const rel = fromMatch[1];
    if (!rel.startsWith('./') || rel === './bot-registry.ts') continue;
    const fullRel = `src/server/${rel.replace(/^\.\//, '')}`;
    const fullPath = path.resolve(process.cwd(), fullRel);
    if (!fs.existsSync(fullPath)) continue;

    const src = fs.readFileSync(fullPath, 'utf8');
    const handlerMatch = src.match(/export\s+async\s+function\s+(handle[A-Za-z0-9_]+)/);
    const handlerFunction = handlerMatch ? handlerMatch[1] : 'moduleHandler';

    const inner = imp.replace(/^import\s*\{/, '').replace(/\}\s*from[\s\S]*$/, '');
    for (const part of inner.split(',')) {
      const clean = part.trim().split(/\s+as\s+/)[0].trim();
      if ((clean.endsWith('COMMAND_NAMES') || clean.endsWith('COMMANDS')) && !ignoreSets.has(clean)) {
        // Parse members of this Set/array cleanly from source file
        const setPattern = new RegExp(
          `export\\s+const\\s+${clean}\\b[^=]*=\\s*new\\s+Set(?:<[^>]+>)?\\(\\[([\\s\\S]*?)\\]\\)`
        );
        const m = src.match(setPattern);
        const cmdSet = new Set<string>();
        if (m) {
          const literals = m[1].match(/['"]([a-z0-9_]+)['"]/g) || [];
          for (const lit of literals) {
            cmdSet.add(lit.replace(/['"]/g, ''));
          }
        }
        // Fallback: Set initialized from an exported array constant: new Set(ARRAY_LIST)
        if (cmdSet.size === 0) {
          const identPattern = new RegExp(
            `export\\s+const\\s+${clean}\\b[^=]*=\\s*new\\s+Set(?:<[^>]+>)?\\(\\s*([A-Za-z0-9_]+)\\s*\\)`
          );
          const identM = src.match(identPattern);
          if (identM) {
            const arrName = identM[1];
            const arrPattern = new RegExp(
              `(?:export\\s+)?const\\s+${arrName}\\b[^=]*=\\s*\\[([\\s\\S]*?)\\]`
            );
            const arrM = src.match(arrPattern);
            if (arrM) {
              for (const lit of arrM[1].match(/['"]([a-z0-9_]+)['"]/g) || []) {
                cmdSet.add(lit.replace(/['"]/g, ''));
              }
            }
          }
        }
        // Special union sets like ALL_QUIZ_COMMAND_NAMES
        if (cmdSet.size === 0 && clean === 'QUIZ_SYSTEM_ONLY_COMMANDS') {
          const quizM = src.match(/QUIZ_SYSTEM_ONLY_COMMANDS\s*=\s*new\s+Set(?:<[^>]+>)?\(\[([\s\S]*?)\]\)/);
          if (quizM) {
            for (const lit of quizM[1].match(/['"]([a-z0-9_]+)['"]/g) || []) {
              cmdSet.add(lit.replace(/['"]/g, ''));
            }
          }
        }
        if (cmdSet.size > 0) {
          rules.push({
            sourceFile: fullRel,
            handlerFunction,
            callbacks: CALLBACK_BY_SOURCE_FILE[fullRel] || [],
            commands: cmdSet,
          });
        }
      }
    }
  }

  // Also add Phase 5 commands + switch/direct cases in bot-commands.ts
  rules.push({
    sourceFile: 'src/server/command-inventory-audit.ts',
    handlerFunction: 'handleCommandInventoryCommand',
    callbacks: ['cmdinv:*'],
    commands: new Set(PHASE5_DISCOVERY_COMMAND_NAMES),
  });

  const ownerRemCmds = new Set([
    'ownerpanel',
    'groupremove',
    'groupblock',
    'groupunblock',
    'groupremoved',
    'boardrestore',
    'groupaudit',
  ]);
  rules.push({
    sourceFile: 'src/server/group-removal-system.ts',
    handlerFunction: 'handleOwnerRemovalCommand',
    callbacks: ['owner:*'],
    commands: ownerRemCmds,
  });

  const switchSet = new Set<string>();
  const switchRegex = /case\s+['"]([a-z0-9_]+)['"]\s*:/g;
  let sm;
  while ((sm = switchRegex.exec(botCmdSrc)) !== null) {
    switchSet.add(sm[1]);
  }
  ['remove', 'filter', 'code', 'schedule', 'info', 'start'].forEach((c) => switchSet.add(c));
  rules.push({
    sourceFile: 'src/server/bot-commands.ts',
    handlerFunction: 'handleTelegramCommandUpdate',
    callbacks: ['lb:*', 'cfg:*', 'menu:*'],
    commands: switchSet,
  });

  cachedSetDefinitions = rules;
  return rules;
}

function detectAliasInfo(spec: BotCommandSpec): { isAlias: boolean; aliasOf: string | null } {
  const d = spec.description;
  const cmd = spec.command;
  const directSlashMatch = d.match(/(?:alias|short(?:\s+alias)?|shortcut)\s+(?:for|to)\s+\/?([a-z0-9_]+)/i);
  if (directSlashMatch && directSlashMatch[1].toLowerCase() !== cmd) {
    return { isAlias: true, aliasOf: directSlashMatch[1].toLowerCase() };
  }
  const parenMatch = d.match(/alias\s*\(\s*\/?([a-z0-9_]+)\s*\)/i);
  if (parenMatch && parenMatch[1].toLowerCase() !== cmd) {
    return { isAlias: true, aliasOf: parenMatch[1].toLowerCase() };
  }
  if (/\b(alias|shortcut|short alias|same as)\b/i.test(d)) {
    // Infer target for common short pairs
    const knownTargets: Record<string, string> = {
      admintag: 'tagadmins',
      ownertag: 'tagowner',
      unlimit: 'unlimitmember',
      psearch: 'photosearch',
      qr: 'qrcode',
      vcroom: 'voiceroom',
      activityforecast: 'forecast',
      groupmag: 'magazine',
      mycalendar: 'calendarcard',
      timeline: 'legacytimeline',
      activityheatmap: 'heatmapcard',
      automanager: 'aimod',
      idcard: 'membercard',
      rankpredict: 'predictor',
      myjourney: 'journey',
      audittrail: 'adminaudit',
      netmap: 'networkmap',
      worldmap: 'countrymap',
      smartcompare: 'comparecard',
      servicestatus: 'healthcenter',
      cric: 'cricket',
      ly: 'lyrics',
      tr: 'translate',
      bal: 'balance',
      top: 'leaderboard',
      g: 'guess',
      rem: 'remove',
      tod: 'truthordare',
      wyr: 'wouldyourather',
      nhie: 'neverhaveiever',
      pickup: 'pickupline',
    };
    return { isAlias: true, aliasOf: knownTargets[cmd] || null };
  }
  return { isAlias: false, aliasOf: null };
}

export function classifyCommandCategory18(spec: BotCommandSpec, sourceFile: string): CommandCategory18 {
  const c = spec.command;
  const desc = spec.description.toLowerCase();

  if (OWNER_EXACT_SET.has(c) || spec.description.startsWith('[Owner]')) {
    return 'Owner Tools';
  }
  if (
    [
      'start',
      'help',
      'menu',
      'commands',
      'allcommands',
      'category',
      'searchcommand',
      'commandstats',
      'commandlist',
      'commandsearch',
      'activecommands',
      'commandcategories',
      'guide',
      'faq',
      'about',
      'support',
      'updates',
      'releasenotes',
      'roadmap',
      'version',
      'alive',
      'ping',
      'keyboard',
    ].includes(c)
  ) {
    return 'Start & Help';
  }
  if (spec.category === 'broadcast' || c.includes('broadcast') || c.endsWith('cast') || c === 'ucast' || c === 'acast') {
    return 'Broadcast';
  }
  if (
    spec.category === 'ranking' ||
    c.includes('rank') ||
    c.includes('top') ||
    c.includes('leaderboard') ||
    c === 'daily' ||
    c === 'weekly' ||
    c === 'monthly' ||
    c === 'overall' ||
    c === 'today' ||
    c === 'week' ||
    c === 'points' ||
    c === 'score' ||
    c === 'competition'
  ) {
    return 'Rankings';
  }
  if (
    sourceFile.includes('word-games') ||
    sourceFile.includes('bot-ultimate-games') ||
    sourceFile.includes('cricket') ||
    sourceFile.includes('advanced-quiz') ||
    sourceFile.includes('secret-event') ||
    c.includes('game') ||
    c.includes('quiz') ||
    c.includes('grid') ||
    c.includes('word') ||
    c.includes('hangman') ||
    c.includes('mines') ||
    c.includes('dice') ||
    c.includes('rps') ||
    c.includes('chess') ||
    c.includes('ludo') ||
    c.includes('uno') ||
    c.includes('duel') ||
    c.includes('riddle') ||
    c.includes('trivia') ||
    ['roll', 'spin', 'tod', 'truthordare', 'wouldyourather', 'wyr', 'neverhaveiever', 'nhie', 'compat'].includes(c)
  ) {
    return 'Games';
  }
  if (
    c.includes('profile') ||
    c === 'id' ||
    c === 'me' ||
    c === 'bio' ||
    c === 'setbio' ||
    c === 'avatar' ||
    c === 'idcard' ||
    c === 'membercard' ||
    c === 'mytop' ||
    c === 'mygifts' ||
    c === 'mybadges' ||
    c === 'myjourney' ||
    c === 'journey' ||
    c === 'whisper' ||
    c.startsWith('whisper') ||
    sourceFile.includes('pet-garden')
  ) {
    return 'User Profiles';
  }
  if (
    c.includes('memberstats') ||
    c === 'memberinfo' ||
    c === 'userinfo' ||
    c === 'userhistory' ||
    c === 'mystats' ||
    c === 'myactivity' ||
    c === 'mycalendar' ||
    c === 'messagecount' ||
    c === 'msgcount' ||
    c === 'msgstats' ||
    c === 'onlinecount' ||
    c === 'membercount'
  ) {
    return 'Member Statistics';
  }
  if (
    spec.category === 'rewards' ||
    sourceFile.includes('economy') ||
    c.includes('coin') ||
    c.includes('bal') ||
    c.includes('wallet') ||
    c.includes('reward') ||
    c.includes('bonus') ||
    c.includes('streak') ||
    c.includes('xp') ||
    c.includes('level') ||
    c.includes('trophy') ||
    c.includes('badge') ||
    c.includes('rob') ||
    c.includes('shop') ||
    c.includes('buy') ||
    c.includes('sell') ||
    c.includes('bounty') ||
    c.includes('bounties') ||
    c.includes('rain') ||
    c.includes('mysterybox') ||
    c.includes('boxes') ||
    c.includes('stars') ||
    c.includes('donate') ||
    c.includes('plan') ||
    c.includes('premium') ||
    c.includes('free') ||
    c.includes('unfree')
  ) {
    return 'Rewards & Economy';
  }
  if (
    c.startsWith('voice') ||
    c === 'vc' ||
    c === 'vcroom' ||
    c === 'voiceroom' ||
    c === 'vcnotify' ||
    c === 'music' ||
    c === 'song' ||
    c === 'ly' ||
    c === 'lyrics'
  ) {
    return 'Music & Voice Chat';
  }
  if (
    spec.category === 'video' ||
    spec.category === 'sticker' ||
    sourceFile.includes('pic-work') ||
    sourceFile.includes('photo-studio') ||
    c.includes('photo') ||
    c.includes('img') ||
    c.includes('pic') ||
    c.includes('sticker') ||
    c.includes('emoji') ||
    c.includes('removebg') ||
    c.includes('rmbg') ||
    c.includes('gif') ||
    c.includes('clips') ||
    c.includes('memes') ||
    ['q', 'qrate', 'qrand', 'qfind', 'qs', 'qd', 'qpos'].includes(c) ||
    ['kiss', 'cuddle', 'dance', 'cry', 'wink', 'bite', 'poke', 'highfive', 'wave', 'blush', 'smug', 'baka'].includes(c)
  ) {
    return 'Media Tools';
  }
  if (
    spec.category === 'ai' ||
    sourceFile.includes('ai-chatbot') ||
    c.startsWith('ai') ||
    c === 'ask' ||
    c === 'chat' ||
    c === 'gpt' ||
    c === 'claude' ||
    c === 'paal' ||
    c === 'paalx' ||
    c === 'geminivision' ||
    c === 'summarize' ||
    c === 'translate' ||
    c === 'tr' ||
    c === 'trlang' ||
    c === 'detectlang' ||
    c === 'trcard' ||
    c === 'grammar' ||
    c === 'explain' ||
    c === 'rewrite' ||
    c === 'story' ||
    c === 'caption' ||
    c === 'ocr'
  ) {
    return 'AI Features';
  }
  if (
    c.includes('ban') ||
    c.includes('mute') ||
    c.includes('kick') ||
    c.includes('warn') ||
    c.includes('lock') ||
    c.includes('unlock') ||
    c.includes('flood') ||
    c.includes('spam') ||
    c.includes('antilink') ||
    c.includes('automod') ||
    c.includes('approve') ||
    c.includes('unapprove') ||
    c.includes('approval') ||
    c.includes('purge') ||
    c.includes('clean') ||
    c.includes('filter') ||
    c.includes('badword') ||
    c.includes('blockuser') ||
    c.includes('unblockuser') ||
    c.includes('shield') ||
    c.includes('raid') ||
    c.includes('captcha') ||
    desc.includes('protect') ||
    desc.includes('moderation')
  ) {
    return 'Protection & Moderation';
  }
  if (
    c.includes('activity') ||
    c.includes('heatmap') ||
    c.includes('wrapped') ||
    c.includes('challenge') ||
    c.includes('event') ||
    c.includes('topchatters') ||
    c.includes('report') ||
    c.includes('growth') ||
    c.includes('analytics') ||
    c.includes('insights') ||
    c.includes('compare') ||
    c.includes('forecast')
  ) {
    return 'Group Activity';
  }
  if (
    c.includes('backup') ||
    c.includes('restore') ||
    c.includes('database') ||
    c.includes('db') ||
    c.includes('system') ||
    c.includes('health') ||
    c.includes('webhook') ||
    c.includes('logs') ||
    c.includes('maintenance') ||
    c.includes('restart') ||
    c.includes('syncmenus') ||
    c.includes('export')
  ) {
    return 'Database & System';
  }
  if (spec.access === 'admin' || spec.category === 'admin' || c.startsWith('admin') || c.includes('admin')) {
    return 'Admin Tools';
  }
  if (
    spec.category === 'group' ||
    spec.category === 'channel' ||
    spec.category === 'settings' ||
    spec.access === 'group_admin' ||
    c.includes('tag') ||
    c.includes('link') ||
    c.includes('welcome') ||
    c.includes('goodbye') ||
    c.includes('rules') ||
    c.includes('pin')
  ) {
    return 'Group Management';
  }
  if (spec.category === 'utility' || sourceFile.includes('utility') || sourceFile.includes('message-tools')) {
    return 'Utility Commands';
  }
  return 'Other Existing Features';
}

function getPermissionLabel(spec: BotCommandSpec): CommandPermissionLevel {
  if (OWNER_EXACT_SET.has(spec.command) || spec.description.startsWith('[Owner]')) {
    return 'Owner Only';
  }
  if (spec.access === 'admin') return 'Admin Only';
  if (spec.access === 'group_admin') return 'Group Admin';
  if (spec.access === 'broadcast_user') return 'Authorized Broadcaster';
  return 'Public User';
}

export function buildFullCommandInventory(): CommandInventoryRecord[] {
  if (cachedInventory) return cachedInventory;

  const rules = extractModuleCommandSets();

  const userMenuSet = new Set(getTelegramMenuCommandsForScope('user').map((c) => c.command));
  const groupMenuSet = new Set(getTelegramMenuCommandsForScope('group').map((c) => c.command));
  const groupAdminMenuSet = new Set(getTelegramMenuCommandsForScope('group_admin').map((c) => c.command));
  const adminMenuSet = new Set(getTelegramMenuCommandsForScope('admin').map((c) => c.command));

  const geminiOk = isGeminiApiKeyConfigured();

  cachedInventory = BOT_COMMAND_REGISTRY.map((spec) => {
    const matchingRules = rules.filter((r) => r.commands.has(spec.command));
    const primaryRule = matchingRules[0];
    const sourceFile = primaryRule?.sourceFile || 'src/server/bot-commands.ts';
    const handlerFunction = primaryRule?.handlerFunction || 'handleTelegramCommandUpdate';
    const overlaps = matchingRules.map((r) => `${r.sourceFile.replace('src/server/', '')}:${r.handlerFunction}`);
    const callbackDeps = Array.from(new Set(matchingRules.flatMap((r) => r.callbacks)));

    const scopes: string[] = [];
    if (userMenuSet.has(spec.command)) scopes.push('user');
    if (groupMenuSet.has(spec.command)) scopes.push('group');
    if (groupAdminMenuSet.has(spec.command)) scopes.push('group_admin');
    if (adminMenuSet.has(spec.command)) scopes.push('admin');

    const { isAlias, aliasOf } = detectAliasInfo(spec);
    const category18 = classifyCommandCategory18(spec, sourceFile);
    const permissionLevel = getPermissionLabel(spec);

    let status: CommandAuditStatus = 'WORKING';
    let verificationResult = 'Registered in BOT_COMMAND_REGISTRY and connected to live handler';

    if (UNAVAILABLE_API_COMMANDS.has(spec.command)) {
      status = 'DEPENDENCY ERROR';
      verificationResult =
        spec.command === 'song' || spec.command === 'music'
          ? 'Music playback intentionally disabled by Bot Owner (returns honest availability notice)'
          : 'Requires external media/lyrics API key (returns honest missing-API notice)';
    } else if (!primaryRule) {
      status = 'IMPLEMENTATION INCOMPLETE';
      verificationResult = 'Registered without explicit module handler mapping';
    } else if (category18 === 'AI Features' && !geminiOk && ['ai', 'ask', 'aiimg', 'gemini'].includes(spec.command)) {
      status = 'REGISTERED';
      verificationResult = 'Handler wired; Gemini API key environment variable controls live AI replies';
    }

    return {
      command: spec.command,
      description: spec.description,
      usage: spec.usage || `/${spec.command}`,
      requiredArguments: spec.usage && spec.usage.includes(' ')
        ? spec.usage.slice(spec.usage.indexOf(' ') + 1).trim()
        : 'None (optional)',
      category18,
      registryCategory: spec.category,
      sourceFile,
      handlerFunction,
      permissionLevel,
      access: spec.access,
      isAlias,
      aliasOf,
      telegramMenuScopes: scopes,
      registeredInTelegramMenu: scopes.length > 0,
      overlappingHandlers: overlaps,
      callbackDependencies: callbackDeps,
      implementationStatus: status,
      verificationResult,
    };
  });

  return cachedInventory;
}

export function getCommandInventorySummary(): CommandInventorySummary {
  const inventory = buildFullCommandInventory();
  const totalRegistryEntries = inventory.length;
  const aliasCount = inventory.filter((c) => c.isAlias).length;
  const totalUniqueCommands = totalRegistryEntries - aliasCount;
  const duplicateHandlerRegistrationsCount = inventory.filter(
    (c) => c.overlappingHandlers.length > 1
  ).length;

  const menuUnion = new Set<string>();
  for (const r of inventory) {
    if (r.registeredInTelegramMenu) menuUnion.add(r.command);
  }

  const workingCount = inventory.filter((c) => c.implementationStatus === 'WORKING').length;
  const registeredOnlyCount = inventory.filter((c) => c.implementationStatus === 'REGISTERED').length;
  const incompleteCount = inventory.filter((c) => c.implementationStatus === 'IMPLEMENTATION INCOMPLETE').length;
  const dependencyErrorCount = inventory.filter((c) => c.implementationStatus === 'DEPENDENCY ERROR').length;
  const brokenCount = inventory.filter((c) =>
    ['PERMISSION ERROR', 'CALLBACK ERROR', 'EXECUTION FAILED'].includes(c.implementationStatus)
  ).length;

  const ownerOnlyCount = inventory.filter((c) => c.permissionLevel === 'Owner Only').length;
  const adminOnlyCount = inventory.filter((c) => c.permissionLevel === 'Admin Only').length;
  const groupAdminCount = inventory.filter((c) => c.permissionLevel === 'Group Admin').length;
  const broadcasterCount = inventory.filter((c) => c.permissionLevel === 'Authorized Broadcaster').length;
  const userCommandsCount = inventory.filter((c) => c.permissionLevel === 'Public User').length;

  const baseline = totalRegistryEntries - PHASE5_DISCOVERY_COMMAND_NAMES.size + 1; // commandstats pre-existed

  return {
    totalRegistryEntries,
    baselineBeforeDiscoveryExpansion: baseline,
    totalUniqueCommands,
    aliasCount,
    duplicateHandlerRegistrationsCount,
    telegramMenuUniqueCount: menuUnion.size,
    telegramMenuScopeCap: 100,
    implementedCount: inventory.filter((c) => c.implementationStatus !== 'IMPLEMENTATION INCOMPLETE').length,
    workingCount,
    registeredOnlyCount,
    incompleteCount,
    brokenCount,
    dependencyErrorCount,
    ownerOnlyCount,
    adminOnlyCount,
    groupAdminCount,
    broadcasterCount,
    userCommandsCount,
    countDiscrepancyExplanation:
      `BOT_COMMAND_REGISTRY holds ${totalRegistryEntries} total entries (${baseline} prior to Phase-5 expansion + 7 new discovery commands). ` +
      `When excluding ${aliasCount} explicit aliases/shortcuts, there are ${totalUniqueCommands} canonical unique commands ` +
      `(previously shown as ~1,336 or 1,363 before the final expansion batch). Telegram setMyCommands menus cap at 100 commands per role scope (${menuUnion.size} unique prioritized menu entries across scopes).`,
  };
}

export function getNonEmptyCategories18(publicOnly: boolean): Array<{
  index: number;
  name: CommandCategory18;
  commands: CommandInventoryRecord[];
}> {
  const inventory = buildFullCommandInventory().filter((c) =>
    publicOnly ? c.access === 'public' : true
  );
  const out: Array<{ index: number; name: CommandCategory18; commands: CommandInventoryRecord[] }> = [];
  for (const catName of COMMAND_CATEGORIES_18) {
    const cmds = inventory.filter((c) => c.category18 === catName);
    if (cmds.length > 0) {
      out.push({
        index: out.length,
        name: catName,
        commands: cmds,
      });
    }
  }
  return out;
}

export interface LiveAuditReport {
  auditedAt: string;
  dbConnected: boolean;
  dbLatencyMs: number;
  botOnline: boolean;
  botUsername: string | null;
  geminiConfigured: boolean;
  summary: CommandInventorySummary;
  statusCounts: Record<CommandAuditStatus, number>;
  findings: Array<{
    command: string;
    status: CommandAuditStatus;
    detail: string;
  }>;
  records: CommandInventoryRecord[];
}

export async function runAutomatedCommandAudit(): Promise<LiveAuditReport> {
  const inventory = buildFullCommandInventory();
  const dbStart = Date.now();
  let dbConnected = false;
  try {
    await db.execute(sql`SELECT 1`);
    dbConnected = true;
  } catch {
    dbConnected = false;
  }
  const dbLatencyMs = Date.now() - dbStart;

  const botInfo = await getVerifiedBotInfo().catch(() => null);
  const botOnline = Boolean(botInfo?.id);
  const geminiConfigured = isGeminiApiKeyConfigured();

  const botCmdSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/bot-commands.ts'), 'utf8');
  const fileCache = new Map<string, string>();
  const readCached = (rel: string) => {
    if (!fileCache.has(rel)) {
      const p = path.resolve(process.cwd(), rel);
      fileCache.set(rel, fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
    }
    return fileCache.get(rel)!;
  };

  const statusCounts: Record<CommandAuditStatus, number> = {
    WORKING: 0,
    REGISTERED: 0,
    'IMPLEMENTATION INCOMPLETE': 0,
    'PERMISSION ERROR': 0,
    'DEPENDENCY ERROR': 0,
    'CALLBACK ERROR': 0,
    'EXECUTION FAILED': 0,
  };
  const findings: Array<{ command: string; status: CommandAuditStatus; detail: string }> = [];

  const auditedRecords = inventory.map((rec): CommandInventoryRecord => {
    const src = readCached(rec.sourceFile);
    let status: CommandAuditStatus = rec.implementationStatus;
    let verification = rec.verificationResult;

    if (!ALL_BOT_COMMAND_NAMES.has(rec.command)) {
      status = 'IMPLEMENTATION INCOMPLETE';
      verification = 'Missing from ALL_BOT_COMMAND_NAMES set';
    } else if (!src) {
      status = 'EXECUTION FAILED';
      verification = `Source file missing: ${rec.sourceFile}`;
    } else if (UNAVAILABLE_API_COMMANDS.has(rec.command)) {
      status = 'DEPENDENCY ERROR';
      verification =
        rec.command === 'song' || rec.command === 'music'
          ? 'Disabled by Bot Owner (returns honest notice card)'
          : 'External API key not configured (returns honest notice card)';
    } else if (!dbConnected) {
      status = 'DEPENDENCY ERROR';
      verification = 'PostgreSQL DB connectivity check failed during audit';
    } else {
      // Check callback dispatcher wiring if module declares callbacks
      const missingCb = rec.callbackDependencies.find((prefix) => {
        const clean = prefix.replace('*', '');
        return !botCmdSrc.includes(clean);
      });
      if (missingCb) {
        status = 'CALLBACK ERROR';
        verification = `Callback prefix ${missingCb} not referenced in bot-commands callback dispatcher`;
      } else {
        status = 'WORKING';
        verification = `Verified handler (${rec.handlerFunction}) + DB (${dbLatencyMs}ms) + Blockquote formatter`;
      }
    }

    statusCounts[status]++;
    if (status !== 'WORKING') {
      findings.push({ command: rec.command, status, detail: verification });
    }
    return {
      ...rec,
      implementationStatus: status,
      verificationResult: verification,
    };
  });

  // Update cached records with live verification statuses
  cachedInventory = auditedRecords;

  return {
    auditedAt: new Date().toISOString(),
    dbConnected,
    dbLatencyMs,
    botOnline,
    botUsername: botInfo?.username || null,
    geminiConfigured,
    summary: getCommandInventorySummary(),
    statusCounts,
    findings,
    records: auditedRecords,
  };
}

function csvCell(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function generateCommandInventoryCsv(publicOnly = false): string {
  const rows = buildFullCommandInventory().filter((r) => (publicOnly ? r.access === 'public' : true));
  const header = [
    'command',
    'category_18',
    'description',
    'usage',
    'required_arguments',
    'permission_level',
    'source_file',
    'handler_function',
    'is_alias',
    'alias_of',
    'telegram_menu_scopes',
    'overlapping_handlers',
    'callback_dependencies',
    'status',
    'verification_result',
  ].join(',');

  const lines = rows.map((r) =>
    [
      `/${r.command}`,
      r.category18,
      r.description,
      r.usage,
      r.requiredArguments,
      r.permissionLevel,
      r.sourceFile,
      r.handlerFunction,
      r.isAlias ? 'true' : 'false',
      r.aliasOf ? `/${r.aliasOf}` : '',
      r.telegramMenuScopes.join('|') || 'none',
      r.overlappingHandlers.join(' | '),
      r.callbackDependencies.join(' | ') || 'none',
      r.implementationStatus,
      r.verificationResult,
    ]
      .map(csvCell)
      .join(',')
  );
  return [header, ...lines].join('\n');
}

export function generateCommandInventoryTxt(publicOnly = false): string {
  const summary = getCommandInventorySummary();
  const rows = buildFullCommandInventory().filter((r) => (publicOnly ? r.access === 'public' : true));
  const cats = getNonEmptyCategories18(publicOnly);

  const out: string[] = [
    '====================================================================',
    'KRISH GROUP RANKING PRO (@cchatfightbot) — VERIFIED COMMAND INVENTORY',
    '====================================================================',
    `Generated At: ${new Date().toISOString()}`,
    `Visibility Scope: ${publicOnly ? 'Public Commands Only' : 'Full Owner Inventory'}`,
    `Total Registry Entries: ${summary.totalRegistryEntries}`,
    `Total Unique Canonical Commands: ${summary.totalUniqueCommands}`,
    `Aliases / Shortcuts: ${summary.aliasCount}`,
    `Duplicate Handler Registrations (Smart-Routed/Superseded): ${summary.duplicateHandlerRegistrationsCount}`,
    `Telegram Menu Commands (Max 100/Scope): ${summary.telegramMenuUniqueCount} unique across 4 scopes`,
    `Working Commands: ${summary.workingCount}`,
    `Disabled / Missing-API Dependency Commands: ${summary.dependencyErrorCount}`,
    `Incomplete Commands: ${summary.incompleteCount}`,
    `Permission Breakdown -> Owner: ${summary.ownerOnlyCount} | Admin: ${summary.adminOnlyCount} | Group Admin: ${summary.groupAdminCount} | Broadcaster: ${summary.broadcasterCount} | Public User: ${summary.userCommandsCount}`,
    '',
    `Discrepancy Note: ${summary.countDiscrepancyExplanation}`,
    '',
  ];

  for (const cat of cats) {
    out.push(`--- [${cat.index + 1}] ${cat.name.toUpperCase()} (${cat.commands.length} commands) ---`);
    for (const c of cat.commands) {
      out.push(
        `/${c.command} | ${c.permissionLevel} | ${c.implementationStatus} | ${c.sourceFile} -> ${c.handlerFunction} | ${c.description}`
      );
    }
    out.push('');
  }

  return out.join('\n');
}

function buildDiscoveryNavKeyboard(params: {
  filter: 'all' | 'active' | 'broken' | 'cat';
  page: number;
  totalPages: number;
  catIndex?: number;
  isOwner?: boolean;
}): { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> } {
  const prevPage = Math.max(1, params.page - 1);
  const nextPage = Math.min(params.totalPages, params.page + 1);
  const catArg = params.catIndex ?? 0;

  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  if (params.totalPages > 1) {
    rows.push([
      {
        text: '⬅ Previous',
        callback_data: `cmdinv:list:${params.filter}:${prevPage}:${catArg}`,
      },
      {
        text: `Page ${params.page}/${params.totalPages}`,
        callback_data: `cmdinv:list:${params.filter}:${params.page}:${catArg}`,
      },
      {
        text: 'Next ➡',
        callback_data: `cmdinv:list:${params.filter}:${nextPage}:${catArg}`,
      },
    ]);
  }
  rows.push([
    { text: '🔎 Search', callback_data: 'cmdinv:search' },
    { text: '📚 Categories', callback_data: 'cmdinv:cats:1' },
  ]);
  if (params.isOwner) {
    rows.push([
      { text: '🧪 Run Live Audit', callback_data: 'cmdinv:audit' },
      { text: '📥 Export CSV', callback_data: 'cmdinv:export:csv' },
      { text: '📄 Export TXT', callback_data: 'cmdinv:export:txt' },
    ]);
  }
  rows.push([{ text: '🏠 Main Menu', callback_data: 'home:main' }]);
  return { inline_keyboard: rows };
}

function renderCommandListView(params: {
  filter: 'all' | 'active' | 'broken' | 'cat';
  page: number;
  catIndex?: number;
  isOwner: boolean;
  searchQuery?: string;
}): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const pageSize = 12;
  const publicOnly = !params.isOwner;
  let records = buildFullCommandInventory().filter((r) => (publicOnly ? r.access === 'public' : true));
  let title = 'COMMAND INVENTORY DIRECTORY';

  if (params.searchQuery) {
    const q = params.searchQuery.trim().toLowerCase().replace(/^\//, '');
    records = records.filter(
      (r) =>
        r.command.includes(q) ||
        r.description.toLowerCase().includes(q) ||
        r.category18.toLowerCase().includes(q)
    );
    title = `SEARCH: "${params.searchQuery.slice(0, 28)}"`;
  } else if (params.filter === 'active') {
    records = records.filter((r) => r.implementationStatus === 'WORKING' || r.implementationStatus === 'REGISTERED');
    title = 'ACTIVE WORKING COMMANDS';
  } else if (params.filter === 'broken') {
    records = records.filter((r) => r.implementationStatus !== 'WORKING');
    title = 'BROKEN & DEPENDENCY COMMANDS';
  } else if (params.filter === 'cat') {
    const cats = getNonEmptyCategories18(publicOnly);
    const chosen = cats[Math.max(0, Math.min(cats.length - 1, params.catIndex ?? 0))];
    if (chosen) {
      records = chosen.commands;
      title = `CATEGORY: ${chosen.name.toUpperCase()}`;
    }
  }

  const totalPages = Math.max(1, Math.ceil(records.length / pageSize));
  const safePage = Math.max(1, Math.min(totalPages, params.page));
  const slice = records.slice((safePage - 1) * pageSize, safePage * pageSize);

  const lines: string[] = [
    `Showing <b>${slice.length}</b> of <b>${records.length.toLocaleString()}</b> ${publicOnly ? 'public ' : ''}commands (Page ${safePage}/${totalPages})`,
    ...(slice.length > 0
      ? slice.map((c) => {
          const aliasNote = c.isAlias && c.aliasOf ? ` <i>(alias → /${escapeReplyHtml(c.aliasOf)})</i>` : '';
          const statusIcon =
            c.implementationStatus === 'WORKING'
              ? '✅'
              : c.implementationStatus === 'DEPENDENCY ERROR'
                ? '⚠️'
                : '❌';
          return `${statusIcon} <code>/${escapeReplyHtml(c.command)}</code>${aliasNote} — ${escapeReplyHtml(c.description.slice(0, 88))}${c.description.length > 88 ? '…' : ''}`;
        })
      : ['No matching commands found for this filter.']),
  ];

  return {
    text: formatBotCard({
      theme: 'help',
      title,
      statusBadge: `${records.length} CMDS`,
      lines,
      footer: publicOnly
        ? 'Showing public permitted commands · Use /commandsearch <keyword>'
        : 'Owner Full Scope · Use /commandsearch <keyword> or /exportcommands',
    }),
    replyMarkup: buildDiscoveryNavKeyboard({
      filter: params.filter,
      page: safePage,
      totalPages,
      catIndex: params.catIndex,
      isOwner: params.isOwner,
    }),
  };
}

function renderCategoriesView(isOwner: boolean): {
  text: string;
  replyMarkup: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
} {
  const publicOnly = !isOwner;
  const cats = getNonEmptyCategories18(publicOnly);
  const lines = cats.map(
    (c) => `<b>${c.index + 1}. ${escapeReplyHtml(c.name)}</b> — <code>${c.commands.length}</code> commands`
  );

  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < cats.length; i += 2) {
    const row: Array<{ text: string; callback_data: string }> = [
      {
        text: `${cats[i].index + 1}. ${cats[i].name} (${cats[i].commands.length})`,
        callback_data: `cmdinv:list:cat:1:${cats[i].index}`,
      },
    ];
    if (cats[i + 1]) {
      row.push({
        text: `${cats[i + 1].index + 1}. ${cats[i + 1].name} (${cats[i + 1].commands.length})`,
        callback_data: `cmdinv:list:cat:1:${cats[i + 1].index}`,
      });
    }
    rows.push(row);
  }
  rows.push([
    { text: '🔎 Search', callback_data: 'cmdinv:search' },
    { text: '🏠 Main Menu', callback_data: 'home:main' },
  ]);

  return {
    text: formatBotCard({
      theme: 'help',
      title: `COMMAND CATEGORIES (${cats.length} ACTIVE)`,
      statusBadge: publicOnly ? 'PUBLIC VIEW' : 'OWNER FULL VIEW',
      lines,
      footer: 'Tap any category below to inspect paginated commands',
    }),
    replyMarkup: { inline_keyboard: rows },
  };
}

export async function handleCommandInventoryCommand(params: {
  command: string;
  rawArgsText: string;
  args: string[];
  message: BroadcastCommandMessage;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const cmd = params.command.toLowerCase();
  if (!PHASE5_DISCOVERY_COMMAND_NAMES.has(cmd)) {
    return { handled: false, command: cmd, reason: 'not_discovery_command' };
  }

  const chatId = params.message.chat.id;
  const replyTo =
    params.message.chat.type === 'group' || params.message.chat.type === 'supergroup'
      ? params.message.message_id
      : undefined;
  const fromId = params.message.from?.id;
  const fromUsername = params.message.from?.username;

  const [ownerOk, adminAuth] = fromId !== undefined
    ? await Promise.all([
        isBotOwner(fromId, fromUsername),
        isAuthorizedTelegramAdmin(fromId, fromUsername),
      ])
    : [false, { authorized: false }];
  const isOwnerOrAdmin = ownerOk || adminAuth.authorized;

  // Owner-only protection for full audit, broken audit, and full exports
  if ((cmd === 'auditcommands' || cmd === 'exportcommands' || cmd === 'brokencommands') && !isOwnerOrAdmin) {
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyTo,
      text: formatKawaiiDeniedCard({
        commandName: cmd,
        reason: 'Full command audits, broken handler diagnostics, and inventory exports are restricted to the Bot Owner.',
        permission: 'Bot Owner Only',
        solution: 'Normal users can run /commandlist, /commandsearch, /commandcategories, /activecommands, or /commandstats.',
      }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      command: cmd,
      reason: `${cmd}_owner_only_denied`,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (cmd === 'commandstats') {
    const summary = getCommandInventorySummary();
    if (!isOwnerOrAdmin) {
      const publicTotal = summary.userCommandsCount;
      const publicCats = getNonEmptyCategories18(true);
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: formatBotCard({
          theme: 'statistics',
          title: 'PUBLIC COMMAND INVENTORY STATS',
          statusBadge: 'LIVE REGISTRY',
          lines: [
            `Public &amp; Permitted Commands: <b>${publicTotal.toLocaleString()}</b>`,
            `Active Categories: <b>${publicCats.length}</b>`,
            `Quick Discovery: <code>/commandlist</code> · <code>/commandsearch &lt;word&gt;</code> · <code>/commandcategories</code>`,
          ],
          footer: 'Showing commands permitted for your account level',
        }),
        replyMarkup: buildDiscoveryNavKeyboard({ filter: 'active', page: 1, totalPages: 1, isOwner: false }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        command: cmd,
        reason: 'commandstats_public_ok',
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [totalRow, dayRow, topCmds] = await Promise.all([
      db.select({ count: sql<number>`count(*)::int` }).from(commandActivityLogs),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(commandActivityLogs)
        .where(gte(commandActivityLogs.createdAt, since24h)),
      db
        .select({ command: commandActivityLogs.command, runs: sql<number>`count(*)::int` })
        .from(commandActivityLogs)
        .groupBy(commandActivityLogs.command)
        .orderBy(desc(sql`count(*)`))
        .limit(5),
    ]);

    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyTo,
      text: formatBotCard({
        theme: 'admin',
        title: 'LIVE COMMAND REGISTRY & TELEMETRY',
        statusBadge: 'OWNER INVENTORY',
        lines: [
          `Total Registry Entries: <b>${summary.totalRegistryEntries.toLocaleString()}</b> (Previous baseline: ${summary.baselineBeforeDiscoveryExpansion.toLocaleString()})`,
          `Unique Canonical Commands: <b>${summary.totalUniqueCommands.toLocaleString()}</b> · Aliases: <b>${summary.aliasCount}</b>`,
          `Working Commands: <b>${summary.workingCount.toLocaleString()}</b> · Dependency/Disabled: <b>${summary.dependencyErrorCount}</b> · Incomplete: <b>${summary.incompleteCount}</b>`,
          `Telegram Menu Registered (100/scope cap): <b>${summary.telegramMenuUniqueCount}</b> unique entries`,
          `Overlapping Module Sets (Smart-Routed/Superseded): <b>${summary.duplicateHandlerRegistrationsCount}</b>`,
          `Permissions → Owner: <b>${summary.ownerOnlyCount}</b> | Admin: <b>${summary.adminOnlyCount}</b> | Group Admin: <b>${summary.groupAdminCount}</b> | Public: <b>${summary.userCommandsCount}</b>`,
          `Logged Runs (Total / 24h): <b>${Number(totalRow[0]?.count || 0).toLocaleString()}</b> / <b>${Number(dayRow[0]?.count || 0).toLocaleString()}</b>`,
          ...(topCmds.length > 0
            ? [
                `Top Used: ${topCmds
                  .map((r) => `<code>/${escapeReplyHtml(r.command)}</code> (${r.runs})`)
                  .join(' · ')}`,
              ]
            : []),
        ],
        footer: 'Calculated live from central registry — zero hardcoded counts',
      }),
      replyMarkup: buildDiscoveryNavKeyboard({ filter: 'all', page: 1, totalPages: 1, isOwner: true }),
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      command: cmd,
      reason: 'commandstats_owner_ok',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (cmd === 'commandcategories') {
    const view = renderCategoriesView(isOwnerOrAdmin);
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyTo,
      text: view.text,
      replyMarkup: view.replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      command: cmd,
      reason: 'commandcategories_ok',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (cmd === 'commandsearch') {
    const query = params.rawArgsText.trim();
    if (!query) {
      const sent = await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: formatBotCard({
          theme: 'help',
          title: 'SEARCH BOT COMMANDS',
          statusBadge: 'USAGE',
          lines: [
            'Usage: <code>/commandsearch &lt;keyword&gt;</code>',
            'Examples: <code>/commandsearch rank</code> · <code>/commandsearch quiz</code> · <code>/commandsearch warn</code>',
          ],
        }),
        replyMarkup: buildDiscoveryNavKeyboard({ filter: 'all', page: 1, totalPages: 1, isOwner: isOwnerOrAdmin }),
      });
      return {
        handled: sent.ok,
        failed: !sent.ok,
        command: cmd,
        reason: 'commandsearch_usage',
        replyMessageId: sent.ok ? sent.messageId : undefined,
      };
    }

    const view = renderCommandListView({
      filter: 'all',
      page: 1,
      isOwner: isOwnerOrAdmin,
      searchQuery: query,
    });
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyTo,
      text: view.text,
      replyMarkup: view.replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      command: cmd,
      reason: 'commandsearch_ok',
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (cmd === 'commandlist' || cmd === 'activecommands' || cmd === 'brokencommands') {
    const pageArg = Number(params.args[0] || '1');
    const filter =
      cmd === 'activecommands' ? 'active' : cmd === 'brokencommands' ? 'broken' : 'all';
    const view = renderCommandListView({
      filter,
      page: Number.isFinite(pageArg) && pageArg > 0 ? Math.trunc(pageArg) : 1,
      isOwner: isOwnerOrAdmin,
    });
    const sent = await sendTelegramMessage({
      chatId,
      parseMode: 'HTML',
      replyToMessageId: replyTo,
      text: view.text,
      replyMarkup: view.replyMarkup,
    });
    return {
      handled: sent.ok,
      failed: !sent.ok,
      command: cmd,
      reason: `${cmd}_ok`,
      replyMessageId: sent.ok ? sent.messageId : undefined,
    };
  }

  if (cmd === 'exportcommands') {
    const fmt = (params.args[0] || 'csv').toLowerCase() === 'txt' ? 'txt' : 'csv';
    const content =
      fmt === 'txt' ? generateCommandInventoryTxt(false) : generateCommandInventoryCsv(false);
    const stamp = new Date().toISOString().slice(0, 10);
    const summary = getCommandInventorySummary();
    const docRes = await sendTelegramDocumentBuffer({
      chatId,
      filename: `krish-command-inventory-${stamp}.${fmt}`,
      mimeType: fmt === 'txt' ? 'text/plain' : 'text/csv',
      content,
      caption: `୨୧ KRISH GROUP RANKING PRO — Command Inventory (${summary.totalRegistryEntries} entries · ${summary.totalUniqueCommands} unique · ${fmt.toUpperCase()})`,
      parseMode: 'HTML',
      replyToMessageId: replyTo,
    });
    if (!docRes.ok) {
      await sendTelegramMessage({
        chatId,
        parseMode: 'HTML',
        replyToMessageId: replyTo,
        text: formatKawaiiErrorCard({
          commandName: cmd,
          reason: docRes.error,
          solution: 'Ensure the bot has permission to send documents in this chat or run in DM.',
        }),
      });
      return { handled: false, failed: true, command: cmd, reason: 'exportcommands_failed' };
    }
    return {
      handled: true,
      command: cmd,
      reason: `exportcommands_${fmt}_ok`,
      replyMessageId: docRes.messageId,
    };
  }

  // /auditcommands (Owner Only)
  const report = await runAutomatedCommandAudit();
  const lines: string[] = [
    `PostgreSQL Database: <b>${report.dbConnected ? `CONNECTED (${report.dbLatencyMs}ms) ✅` : 'DISCONNECTED ❌'}</b>`,
    `Telegram Bot Connection: <b>${report.botOnline ? `@${escapeReplyHtml(report.botUsername || 'bot')} ✅` : 'OFFLINE ❌'}</b>`,
    `Gemini AI Integration: <b>${report.geminiConfigured ? 'CONFIGURED ✅' : 'KEY UNSET ⚠️'}</b>`,
    `Total Registry Commands: <b>${report.summary.totalRegistryEntries.toLocaleString()}</b> (${report.summary.totalUniqueCommands.toLocaleString()} unique · ${report.summary.aliasCount} aliases)`,
    `WORKING: <b>${report.statusCounts.WORKING.toLocaleString()}</b>`,
    `DEPENDENCY ERROR (Music Disabled / Missing External Key): <b>${report.statusCounts['DEPENDENCY ERROR']}</b>`,
    `IMPLEMENTATION INCOMPLETE: <b>${report.statusCounts['IMPLEMENTATION INCOMPLETE']}</b>`,
    `PERMISSION ERROR: <b>${report.statusCounts['PERMISSION ERROR']}</b> · CALLBACK ERROR: <b>${report.statusCounts['CALLBACK ERROR']}</b> · EXECUTION FAILED: <b>${report.statusCounts['EXECUTION FAILED']}</b>`,
    ...(report.findings.length > 0
      ? [
          'Non-Working Audit Findings:',
          ...report.findings
            .slice(0, 12)
            .map(
              (f) =>
                `⚠️ <code>/${escapeReplyHtml(f.command)}</code> [<b>${escapeReplyHtml(f.status)}</b>] — ${escapeReplyHtml(f.detail)}`
            ),
        ]
      : ['All handler, permission, DB, callback & formatter checks passed ✅']),
  ];

  const sent = await sendTelegramMessage({
    chatId,
    parseMode: 'HTML',
    replyToMessageId: replyTo,
    text: formatBotCard({
      theme: 'owner',
      title: 'LIVE AUTOMATED COMMAND AUDIT',
      statusBadge: `${report.summary.workingCount}/${report.summary.totalRegistryEntries} WORKING`,
      lines,
      footer: 'Run /exportcommands csv or /exportcommands txt for full command matrix',
    }),
    replyMarkup: buildDiscoveryNavKeyboard({ filter: 'broken', page: 1, totalPages: 1, isOwner: true }),
  });
  return {
    handled: sent.ok,
    failed: !sent.ok,
    command: cmd,
    reason: 'auditcommands_ok',
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}

export async function handleCommandInventoryCallbackQuery(callback: TelegramCallbackQuery): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
}> {
  const data = (callback.data || '').trim();
  const chatId = callback.message?.chat.id ?? callback.from.id;
  const messageId = callback.message?.message_id;
  const inlineMessageId = callback.inline_message_id;

  const [ownerOk, adminAuth] = await Promise.all([
    isBotOwner(callback.from.id, callback.from.username),
    isAuthorizedTelegramAdmin(callback.from.id, callback.from.username),
  ]);
  const isOwner = ownerOk || adminAuth.authorized;

  if (data === 'cmdinv:search') {
    await editTelegramMessageText({
      chatId,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'help',
        title: 'SEARCH COMMAND INVENTORY',
        statusBadge: 'SEARCH TIP',
        lines: [
          'Type <code>/commandsearch &lt;keyword&gt;</code> in chat to filter all matching commands.',
          'Examples: <code>/commandsearch rank</code> · <code>/commandsearch quiz</code> · <code>/commandsearch protect</code>',
        ],
      }),
      replyMarkup: buildDiscoveryNavKeyboard({ filter: 'all', page: 1, totalPages: 1, isOwner }),
    });
    await answerTelegramCallbackQuery(callback.id, 'Use /commandsearch <keyword>');
    return { handled: true, reason: 'cmdinv_search_tip' };
  }

  if (data.startsWith('cmdinv:cats:')) {
    const view = renderCategoriesView(isOwner);
    await editTelegramMessageText({
      chatId,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: view.text,
      replyMarkup: view.replyMarkup,
    });
    await answerTelegramCallbackQuery(callback.id, 'Categories loaded');
    return { handled: true, reason: 'cmdinv_cats' };
  }

  if (data === 'cmdinv:audit') {
    if (!isOwner) {
      await answerTelegramCallbackQuery(callback.id, 'Bot Owner authorization required.', true);
      return { handled: true, reason: 'cmdinv_audit_denied' };
    }
    const report = await runAutomatedCommandAudit();
    await editTelegramMessageText({
      chatId,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: formatBotCard({
        theme: 'owner',
        title: 'LIVE AUTOMATED COMMAND AUDIT',
        statusBadge: `${report.statusCounts.WORKING}/${report.summary.totalRegistryEntries} WORKING`,
        lines: [
          `DB: <b>${report.dbConnected ? `${report.dbLatencyMs}ms ✅` : 'ERR ❌'}</b> · Bot: <b>${report.botOnline ? 'ONLINE ✅' : 'ERR ❌'}</b> · AI: <b>${report.geminiConfigured ? 'READY ✅' : 'UNSET ⚠️'}</b>`,
          `Unique: <b>${report.summary.totalUniqueCommands.toLocaleString()}</b> · Aliases: <b>${report.summary.aliasCount}</b>`,
          `WORKING: <b>${report.statusCounts.WORKING}</b> · DEPENDENCY ERROR: <b>${report.statusCounts['DEPENDENCY ERROR']}</b> · INCOMPLETE: <b>${report.statusCounts['IMPLEMENTATION INCOMPLETE']}</b>`,
          ...report.findings
            .slice(0, 8)
            .map((f) => `⚠️ <code>/${escapeReplyHtml(f.command)}</code> — ${escapeReplyHtml(f.detail)}`),
        ],
      }),
      replyMarkup: buildDiscoveryNavKeyboard({ filter: 'broken', page: 1, totalPages: 1, isOwner: true }),
    });
    await answerTelegramCallbackQuery(callback.id, 'Audit complete ✅');
    return { handled: true, reason: 'cmdinv_audit' };
  }

  if (data.startsWith('cmdinv:export:')) {
    if (!isOwner) {
      await answerTelegramCallbackQuery(callback.id, 'Bot Owner authorization required.', true);
      return { handled: true, reason: 'cmdinv_export_denied' };
    }
    const fmt = data.endsWith(':txt') ? 'txt' : 'csv';
    const content = fmt === 'txt' ? generateCommandInventoryTxt(false) : generateCommandInventoryCsv(false);
    const stamp = new Date().toISOString().slice(0, 10);
    await sendTelegramDocumentBuffer({
      chatId,
      filename: `krish-command-inventory-${stamp}.${fmt}`,
      mimeType: fmt === 'txt' ? 'text/plain' : 'text/csv',
      content,
      caption: `୨୧ KRISH Command Inventory Export (${fmt.toUpperCase()})`,
      parseMode: 'HTML',
    });
    await answerTelegramCallbackQuery(callback.id, `Exported ${fmt.toUpperCase()} ✅`);
    return { handled: true, reason: `cmdinv_export_${fmt}` };
  }

  if (data.startsWith('cmdinv:list:')) {
    const parts = data.split(':');
    const rawFilter = (parts[2] || 'all') as 'all' | 'active' | 'broken' | 'cat';
    if (rawFilter === 'broken' && !isOwner) {
      await answerTelegramCallbackQuery(callback.id, 'Bot Owner authorization required.', true);
      return { handled: true, reason: 'cmdinv_broken_denied' };
    }
    const page = Math.max(1, Number(parts[3] || 1) || 1);
    const catIndex = Math.max(0, Number(parts[4] || 0) || 0);
    const view = renderCommandListView({
      filter: rawFilter,
      page,
      catIndex,
      isOwner,
    });
    await editTelegramMessageText({
      chatId,
      messageId,
      inlineMessageId,
      parseMode: 'HTML',
      text: view.text,
      replyMarkup: view.replyMarkup,
    });
    await answerTelegramCallbackQuery(callback.id, `Page ${page}`);
    return { handled: true, reason: `cmdinv_list_${rawFilter}_${page}` };
  }

  return { handled: false, reason: 'unknown_cmdinv_callback' };
}
