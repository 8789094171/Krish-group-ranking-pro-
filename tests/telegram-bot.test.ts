import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeTelegramHtml, parseTelegramCommand } from '../src/server/bot-commands.ts';
import {
  resolveSafeUploadPath,
  validateInlineButtons,
} from '../src/server/broadcast.ts';
import {
  BROADCAST_COMMAND_NAMES,
  parseBroadcastCommandPayload,
} from '../src/server/broadcast-commands.ts';
import {
  isPrivateDevPreviewUrl,
  isPublicHttpsUrl,
  verifyWebhookSecretHeader,
} from '../src/server/telegram.ts';
import { computeGroupXpAndLevel, getTrophyTier } from '../src/server/platform.ts';

test('parseTelegramCommand preserves existing /start, /help, /rank, /top, /stats commands', () => {
  assert.deepEqual(parseTelegramCommand('/start'), {
    command: 'start',
    targetBotUsername: null,
    args: [],
  });

  assert.deepEqual(parseTelegramCommand('/start@cchatfightbot ref_123'), {
    command: 'start',
    targetBotUsername: 'cchatfightbot',
    args: ['ref_123'],
    rawArgsText: 'ref_123',
  });

  assert.deepEqual(parseTelegramCommand('  /TOP@CChatFightBot   weekly  '), {
    command: 'top',
    targetBotUsername: 'cchatfightbot',
    args: ['weekly'],
    rawArgsText: 'weekly',
  });

  for (const cmd of ['help', 'rank', 'stats']) {
    const parsed = parseTelegramCommand(`/${cmd}`);
    assert.equal(parsed?.command, cmd);
  }

  assert.equal(parseTelegramCommand('/unknown'), null);
  assert.equal(parseTelegramCommand('hello world'), null);
  assert.equal(parseTelegramCommand(''), null);
  assert.equal(parseTelegramCommand(undefined), null);
});

test('parseTelegramCommand recognizes all 17 new Group & Channel Broadcast commands', () => {
  const expected = [
    'broadcast',
    'broadcaststats',
    'broadcastpause',
    'broadcastresume',
    'broadcaststop',
    'broadcastcancel',
    'broadcastpin',
    'gbroadcast',
    'gcast',
    'gstats',
    'cbroadcast',
    'ccast',
    'cstats',
    'groups',
    'channels',
    'addgroup',
    'addchannel',
  ];

  for (const cmd of expected) {
    assert.equal(BROADCAST_COMMAND_NAMES.has(cmd), true, `Missing ${cmd} in BROADCAST_COMMAND_NAMES`);
    const parsed = parseTelegramCommand(`/${cmd}@cchatfightbot arg1`);
    assert.equal(parsed?.command, cmd);
    assert.equal(parsed?.targetBotUsername, 'cchatfightbot');
    assert.deepEqual(parsed?.args, ['arg1']);
  }
});

test('parseBroadcastCommandPayload parses text, flags, inline buttons, and rejects unsafe URLs', () => {
  const parsed = parseBroadcastCommandPayload(
    'Weekly ranking update! --pin --dry-run --select=-1001,-1002 --schedule=2026-12-01T12:00:00Z | Open Dashboard :: https://ranking.example.com/leaderboard'
  );
  assert.equal(parsed.parseError, undefined);
  assert.equal(parsed.text, 'Weekly ranking update!');
  assert.equal(parsed.pinMessage, true);
  assert.equal(parsed.dryRun, true);
  assert.deepEqual(parsed.selectedChatIds, ['-1001', '-1002']);
  assert.equal(parsed.scheduledFor?.toISOString(), '2026-12-01T12:00:00.000Z');
  assert.deepEqual(parsed.buttons, [
    [{ text: 'Open Dashboard', url: 'https://ranking.example.com/leaderboard' }],
  ]);

  const badUrl = parseBroadcastCommandPayload('Test | Evil :: javascript:alert(1)');
  assert.ok(badUrl.parseError);

  const localSsrf = parseBroadcastCommandPayload('Test | Local :: https://127.0.0.1/admin');
  assert.ok(localSsrf.parseError);
});

test('validateInlineButtons and resolveSafeUploadPath enforce strict security boundaries', () => {
  assert.equal(
    validateInlineButtons([[{ text: 'Visit', url: 'https://example.com' }]]).ok,
    true
  );
  assert.equal(
    validateInlineButtons([[{ text: 'Bad', url: 'http://169.254.169.254/latest' }]]).ok,
    false
  );
  assert.equal(resolveSafeUploadPath('../etc/passwd'), null);
  assert.equal(resolveSafeUploadPath('a/b/c.jpg'), null);
  assert.ok(resolveSafeUploadPath('550e8400-e29b-41d4-a716-446655440000.jpg'));
});

test('escapeTelegramHtml neutralizes Telegram HTML special characters', () => {
  assert.equal(
    escapeTelegramHtml('<script>alert("x")</script> & <b>Group</b>'),
    '&lt;script&gt;alert("x")&lt;/script&gt; &amp; &lt;b&gt;Group&lt;/b&gt;'
  );
});

test('verifyWebhookSecretHeader and URL validators work safely', () => {
  const prevSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  try {
    process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret-token-987654321';
    assert.equal(verifyWebhookSecretHeader('test-secret-token-987654321'), true);
    assert.equal(verifyWebhookSecretHeader('wrong-secret-token'), false);
    assert.equal(verifyWebhookSecretHeader(''), false);
    assert.equal(verifyWebhookSecretHeader(undefined), false);
  } finally {
    if (prevSecret === undefined) {
      delete process.env.TELEGRAM_WEBHOOK_SECRET;
    } else {
      process.env.TELEGRAM_WEBHOOK_SECRET = prevSecret;
    }
  }

  assert.equal(isPublicHttpsUrl('https://ranking.example.com/api/telegram/webhook'), true);
  assert.equal(isPublicHttpsUrl('http://ranking.example.com/api/telegram/webhook'), false);
  assert.equal(isPublicHttpsUrl('https://localhost:3000/api/telegram/webhook'), false);
  assert.equal(isPublicHttpsUrl('https://127.0.0.1/api/telegram/webhook'), false);
  assert.equal(
    isPrivateDevPreviewUrl('https://ais-dev-abc123.asia-northeast1.run.app/api/telegram/webhook'),
    true
  );
  assert.equal(
    isPrivateDevPreviewUrl('https://ais-pre-abc123.asia-northeast1.run.app/api/telegram/webhook'),
    false
  );
});

test('parseTelegramCommand recognizes /rules command and XP/trophy calculations are deterministic', () => {
  assert.deepEqual(parseTelegramCommand('/rules@cchatfightbot'), {
    command: 'rules',
    targetBotUsername: 'cchatfightbot',
    args: [],
  });

  const low = computeGroupXpAndLevel({
    allTimeScore: 0,
    totalVerifiedEvents: 0,
    totalVerifiedJoins: 0,
    memberCount: 5,
  });
  assert.equal(low.level, 1);
  assert.ok(low.xp >= 0);

  const high = computeGroupXpAndLevel({
    allTimeScore: 500,
    totalVerifiedEvents: 250,
    totalVerifiedJoins: 80,
    memberCount: 400,
  });
  assert.ok(high.level > low.level);
  assert.ok(high.xp > low.xp);
  assert.ok(high.levelProgressPct >= 0 && high.levelProgressPct <= 100);

  assert.equal(getTrophyTier(1), 'champion');
  assert.equal(getTrophyTier(2), 'gold');
  assert.equal(getTrophyTier(3), 'gold');
  assert.equal(getTrophyTier(10), 'silver');
  assert.equal(getTrophyTier(20), 'bronze');
  assert.equal(getTrophyTier(100), 'contender');
  assert.equal(getTrophyTier(null), null);
});

test('BOT_COMMAND_REGISTRY contains all core unique commands and parseTelegramCommand recognizes every single one', async () => {
  const {
    ALL_BOT_COMMAND_NAMES,
    ADMIN_COMMAND_NAMES,
    BOT_COMMAND_REGISTRY,
    getTelegramMenuCommandsForScope,
  } = await import('../src/server/bot-registry.ts');
  const { parseMuteDurationSeconds } = await import('../src/server/bot-extended-commands.ts');
  const { parseRelativeOrIsoSchedule } = await import('../src/server/bot-extended-broadcast.ts');

  const expectedCore = [
    // 1. Basic (11)
    'start', 'help', 'menu', 'profile', 'settings',
    'id', 'ping', 'status', 'support', 'contact', 'feedback',
    // 2. Ranking (21)
    'rank', 'myrank', 'top', 'top10', 'top20', 'top50', 'top100', 'leaderboard',
    'grouprank', 'points', 'score', 'rankhistory', 'dailytop', 'weeklytop',
    'monthlytop', 'countrytop', 'compare', 'refreshrank',
    'globalrank', 'groupcompare', 'memberstats',
    // 3. Group Management & Moderation (25)
    'addgroup', 'groups', 'groupstats', 'growth', 'activity', 'health',
    'rules', 'welcome', 'goodbye', 'antispam', 'antiflood',
    'groupinfo', 'grouphealth', 'groupactivity', 'groupgrowth', 'groupadmins', 'groupmembers',
    'setrules', 'lock', 'unlock', 'mute', 'unmute', 'warn', 'warnings', 'resetwarns',
    // 4. Channel Management (8)
    'addchannel', 'channels', 'channelstats', 'verifychannel',
    'channelinfo', 'channelhealth', 'channeladmins', 'channelgrowth',
    // 5. Broadcast (19)
    'broadcast', 'gbroadcast', 'cbroadcast', 'gcast', 'ccast', 'broadcaststats',
    'gstats', 'cstats', 'broadcastpause', 'broadcastresume', 'broadcaststop',
    'broadcastcancel', 'broadcastpin',
    'ucast', 'acast', 'broadcastlogs', 'broadcastreport', 'schedulebroadcast', 'broadcastqueue',
    // 6. Multi-Bot Clone Manager (12)
    'addbot', 'mybots', 'clones', 'cloneinfo', 'setclone', 'removeclone',
    'clonehelp', 'clonestats', 'clonerank', 'clonebroadcast', 'clonegbroadcast', 'clonecbroadcast',
    // 7. Rewards (9)
    'level', 'xp', 'badges', 'achievements', 'trophy',
    'rewards', 'streak', 'season', 'championship',
    // 8. Reports & Analytics (10)
    'stats', 'reports', 'report', 'analytics', 'export',
    'dailyreport', 'weeklyreport', 'monthlyreport', 'systemhealth', 'databasehealth',
    // 9. Admin & Owner (20)
    'admin', 'users', 'addadmin', 'removeadmin', 'maintenance', 'backup',
    'logs', 'system', 'webhook',
    'userinfo', 'adminlist', 'restart', 'broadcastowner', 'ownerinfo',
    'setwelcome', 'setgoodbye', 'setpoints', 'resetpoints', 'blockuser', 'unblockuser',
    // 10. Future Updates (7)
    'updates', 'roadmap', 'feature_request', 'version', 'releasenotes',
    'changelog', 'suggest',
    // 11. Shared Session & Quiz Controls (4)
    'pause', 'resume', 'stop', 'remove',
  ];

  assert.equal(expectedCore.length, 146);
  assert.ok(BOT_COMMAND_REGISTRY.length >= 200, 'Registry must include at least all baseline commands');
  assert.equal(
    ALL_BOT_COMMAND_NAMES.size,
    BOT_COMMAND_REGISTRY.length,
    'Registry must have zero duplicate commands'
  );
  assert.ok(ADMIN_COMMAND_NAMES.size >= 31, 'Registry must include at least all protected admin commands');

  for (const cmd of expectedCore) {
    assert.equal(ALL_BOT_COMMAND_NAMES.has(cmd), true, `Missing command /${cmd} in registry`);
    const parsed = parseTelegramCommand(`/${cmd}@cchatfightbot testarg`);
    assert.equal(parsed?.command, cmd, `parseTelegramCommand failed for /${cmd}`);
    assert.equal(parsed?.targetBotUsername, 'cchatfightbot');
    assert.deepEqual(parsed?.args, ['testarg']);
  }

  // Scoped menus must NEVER expose admin-only commands to normal users, groups, or group admins
  for (const scope of ['user', 'group', 'group_admin'] as const) {
    const menu = getTelegramMenuCommandsForScope(scope);
    assert.ok(menu.length > 0 && menu.length <= 100);
    for (const item of menu) {
      assert.equal(
        ADMIN_COMMAND_NAMES.has(item.command),
        false,
        `Admin command /${item.command} leaked into ${scope} menu`
      );
    }
  }

  // Admin menu must stay within Telegram's 100-command cap and include core & admin commands
  const adminMenu = getTelegramMenuCommandsForScope('admin');
  assert.ok(adminMenu.length > 0 && adminMenu.length <= 100);
  const adminMenuNames = new Set(adminMenu.map((c) => c.command));
  assert.ok(adminMenuNames.has('admin'));
  assert.ok(adminMenuNames.has('leaderboard'));

  // Mute duration parser unit checks
  assert.deepEqual(parseMuteDurationSeconds('15m'), {
    seconds: 900,
    label: '15 minutes',
    consumed: true,
  });
  assert.deepEqual(parseMuteDurationSeconds('2h'), {
    seconds: 7200,
    label: '2 hours',
    consumed: true,
  });
  assert.deepEqual(parseMuteDurationSeconds('3d'), {
    seconds: 259200,
    label: '3 days',
    consumed: true,
  });
  assert.equal(parseMuteDurationSeconds('spam').consumed, false);

  // Schedule parser unit checks
  const plus30m = parseRelativeOrIsoSchedule('+30m');
  assert.ok(plus30m && plus30m.getTime() > Date.now() + 25 * 60_000);
  const futureIso = parseRelativeOrIsoSchedule('2030-01-01T12:00:00Z');
  assert.equal(futureIso?.toISOString(), '2030-01-01T12:00:00.000Z');
  assert.equal(parseRelativeOrIsoSchedule('2020-01-01T00:00:00Z'), null);
  assert.equal(parseRelativeOrIsoSchedule('not-a-date'), null);
});

test('Multi-Bot AES-256-GCM token encryption round-trip and format validation work safely', async () => {
  const {
    decryptBotToken,
    encryptBotToken,
    isValidTelegramTokenFormat,
  } = await import('../src/server/multi-bot.ts');

  const sampleToken = '1234567890:AAH_ExampleFakeTestTokenValueForUnitTest99';
  assert.equal(isValidTelegramTokenFormat(sampleToken), true);
  assert.equal(isValidTelegramTokenFormat('not-a-valid-token'), false);
  assert.equal(isValidTelegramTokenFormat('123:short'), false);

  const encrypted = encryptBotToken(sampleToken);
  assert.ok(encrypted.startsWith('v1:'), 'Encrypted payload must use versioned AES-256-GCM prefix');
  assert.equal(encrypted.includes(sampleToken), false, 'Ciphertext must never contain plaintext token');
  assert.equal(encrypted.includes('AAH_Example'), false, 'Ciphertext must not leak token prefix');

  const decrypted = decryptBotToken(encrypted);
  assert.equal(decrypted, sampleToken);

  // Two encryptions of the same token must produce distinct IVs/ciphertexts
  const encrypted2 = encryptBotToken(sampleToken);
  assert.notEqual(encrypted, encrypted2);
  assert.equal(decryptBotToken(encrypted2), sampleToken);
});

test('parseLeaderboardCallbackData parses pagination, Top 10/20/50/100 limits, periods, and country filters', async () => {
  const {
    normalizeCountryCode,
    normalizeLeaderboardLimit,
    normalizeLeaderboardPeriod,
    parseLeaderboardCallbackData,
  } = await import('../src/server/bot-leaderboard.ts');

  assert.deepEqual(parseLeaderboardCallbackData('lb:all:20:2:'), {
    valid: true,
    period: 'all_time',
    limit: 20,
    page: 2,
    countryCode: '',
  });

  assert.deepEqual(parseLeaderboardCallbackData('lb:w:50:3:IN'), {
    valid: true,
    period: 'weekly',
    limit: 50,
    page: 3,
    countryCode: 'IN',
  });

  assert.deepEqual(parseLeaderboardCallbackData('lb:d:100:1:US'), {
    valid: true,
    period: 'daily',
    limit: 100,
    page: 1,
    countryCode: 'US',
  });

  assert.deepEqual(parseLeaderboardCallbackData('lb:noop'), { valid: true, noop: true });
  assert.deepEqual(parseLeaderboardCallbackData('bc:confirm:12'), { valid: false });
  assert.deepEqual(parseLeaderboardCallbackData('lb:invalid'), { valid: false });
  assert.equal(normalizeLeaderboardLimit(20), 20);
  assert.equal(normalizeLeaderboardLimit(50), 50);
  assert.equal(normalizeLeaderboardLimit(100), 100);
  assert.equal(normalizeLeaderboardLimit(999), 10);
  assert.equal(normalizeLeaderboardPeriod('monthly'), 'monthly');
  assert.equal(normalizeCountryCode('in'), 'IN');
  assert.equal(normalizeCountryCode('INVALID123'), '');
});


test('Broadcast repair: HTML entity parse error detection and pipe-safe payload parsing work cleanly', async () => {
  const { isTelegramEntityParseError } = await import('../src/server/telegram.ts');

  // Must detect real Telegram 400 HTML entity parse failures from live production logs
  assert.equal(
    isTelegramEntityParseError(
      400,
      'Bad Request: can\'t parse entities: Unsupported start tag "token" at byte offset 176'
    ),
    true
  );
  assert.equal(
    isTelegramEntityParseError(
      400,
      'Bad Request: can\'t parse entities: Unsupported start tag "your" at byte offset 11'
    ),
    true
  );
  assert.equal(
    isTelegramEntityParseError(
      400,
      'Bad Request: can\'t parse entities: Unsupported start tag "bot_token" at byte offset 271'
    ),
    true
  );
  // Must NOT misclassify 403 blocked, 429 FloodWait, or media permission errors as entity parse errors
  assert.equal(isTelegramEntityParseError(403, 'Forbidden: bot was blocked by the user'), false);
  assert.equal(isTelegramEntityParseError(429, 'Too Many Requests: retry after 12'), false);
  assert.equal(
    isTelegramEntityParseError(400, 'Bad Request: not enough rights to send photos to the chat'),
    false
  );

  // Must preserve literal pipe characters (e.g. /aichat on|off) while still parsing real inline buttons
  const withLiteralPipe = parseBroadcastCommandPayload(
    'Use /setpersona <your prompt>, toggle auto-reply with /aichat on|off --dry-run | Open App :: https://example.com'
  );
  assert.equal(withLiteralPipe.parseError, undefined);
  assert.equal(withLiteralPipe.dryRun, true);
  assert.equal(
    withLiteralPipe.text,
    'Use /setpersona <your prompt>, toggle auto-reply with /aichat on|off'
  );
  assert.deepEqual(withLiteralPipe.buttons, [
    [{ text: 'Open App', url: 'https://example.com' }],
  ]);

  // Must preserve message with pipe and no buttons
  const onlyLiteralPipe = parseBroadcastCommandPayload('KRISH GROUP RANKING PRO | Official Update');
  assert.equal(onlyLiteralPipe.parseError, undefined);
  assert.equal(onlyLiteralPipe.text, 'KRISH GROUP RANKING PRO | Official Update');
  assert.deepEqual(onlyLiteralPipe.buttons, []);

  // Must still reject malformed button after a valid button
  const badAfterButton = parseBroadcastCommandPayload(
    'Hello | Valid :: https://example.com | BrokenNoSeparator'
  );
  assert.ok(badAfterButton.parseError);
});

test('All 35 Multi-Feature AI, Vision, Media, Crypto, Social & Utility commands register, parse, and dispatch replies', async () => {
  const { ALL_BOT_COMMAND_NAMES } = await import('../src/server/bot-registry.ts');
  const { handleTelegramCommandUpdate } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');

  const all35 = [
    'image', 'getdraw', 'editimg', 'rmbg', 'see', 'geminivision', 'genvid',
    'gpt', 'paal', 'paalx', 'claude', 'web', 'voice', 'toast', 'crypto',
    'cx', 'xnews', 'setcoin', 'unsetcoin', 'setchain', 'vcnotify', 'setlogger',
    'insta', 'youtube', 'facebook', 'x', 'snap', 'tiktok',
    'news', 'weather', 'movie', 'autotoast', 'autosum', 'encrypt', 'decrypt',
  ];

  for (const cmd of all35) {
    assert.equal(ALL_BOT_COMMAND_NAMES.has(cmd), true, `Missing /${cmd} in BOT_COMMAND_REGISTRY`);
    const parsed = parseTelegramCommand(`/${cmd}@cchatfightbot hello`);
    assert.equal(parsed?.command, cmd, `parseTelegramCommand failed for /${cmd}`);
    assert.equal(parsed?.targetBotUsername, 'cchatfightbot');
    assert.deepEqual(parsed?.args, ['hello']);
  }

  const dryRunCapture = {
    messages: [] as Array<{ chatId: number | string; text: string }>,
    simulatedMemberStatus: 'administrator' as const,
  };

  await runWithBotContext(
    {
      isClone: false,
      botId: null,
      telegramBotId: null,
      username: 'cchatfightbot',
      firstName: 'KRISH BOT',
      displayName: 'KRISH BOT',
      rawToken: '123456:TEST_TOKEN',
      ownerUid: null,
      ownerTelegramId: '70000001',
      cloneAdminTelegramIds: [],
      welcomeMessage: '',
      broadcastFooter: '',
      allowGroupBroadcast: true,
      allowChannelBroadcast: true,
      maintenanceEnabled: false,
      maintenanceMessage: '',
      enabledModules: DEFAULT_CLONE_MODULES,
      dryRunCapture,
    },
    async () => {
      const nowTs = Math.floor(Date.now() / 1000);
      // Test /encrypt -> /decrypt AES-256-GCM round trip through central dispatcher
      const encOutcome = await handleTelegramCommandUpdate({
        updateId: -990001,
        message: {
          message_id: 101,
          date: nowTs,
          chat: { id: 70000001, type: 'private' },
          from: { id: 70000001, is_bot: false, first_name: 'Krish' },
          text: '/encrypt SecretLaunchCode99',
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(encOutcome.handled, true);
      assert.equal(encOutcome.command, 'encrypt');
      const encMsg = dryRunCapture.messages.at(-1)?.text || '';
      const cipherMatch = encMsg.match(/krish1:[^\s<]+/);
      assert.ok(cipherMatch, `Expected krish1 AES-256-GCM payload in reply, got: ${encMsg}`);

      const decOutcome = await handleTelegramCommandUpdate({
        updateId: -990002,
        message: {
          message_id: 102,
          date: nowTs,
          chat: { id: 70000001, type: 'private' },
          from: { id: 70000001, is_bot: false, first_name: 'Krish' },
          text: `/decrypt ${cipherMatch[0]}`,
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(decOutcome.handled, true);
      const decMsg = dryRunCapture.messages.at(-1)?.text || '';
      assert.ok(decMsg.includes('SecretLaunchCode99'), `Expected decrypted text, got: ${decMsg}`);

      // Test /toast & /rmbg usage prompt (ensures real reply delivery)
      const toastOutcome = await handleTelegramCommandUpdate({
        updateId: -990003,
        message: {
          message_id: 103,
          date: nowTs,
          chat: { id: 70000001, type: 'private' },
          from: { id: 70000001, is_bot: false, first_name: 'Krish' },
          text: '/toast Deployment Complete',
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(toastOutcome.handled, true);
      assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('Deployment Complete'));

      const rmbgHelpOutcome = await handleTelegramCommandUpdate({
        updateId: -990004,
        message: {
          message_id: 104,
          date: nowTs,
          chat: { id: 70000001, type: 'private' },
          from: { id: 70000001, is_bot: false, first_name: 'Krish' },
          text: '/rmbg',
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(rmbgHelpOutcome.handled, true);
      assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('reply to a photo'));

      // Test remaining multi-feature commands dispatch & reply reliably without crashing
      const batchCommands = [
        '/image',
        '/getdraw',
        '/editimg',
        '/see',
        '/geminivision',
        '/genvid',
        '/gpt',
        '/paal',
        '/paalx',
        '/claude',
        '/web',
        '/voice',
        '/vcnotify status',
        '/setlogger status',
        '/autotoast status',
        '/autosum status',
        '/insta http://127.0.0.1/bad',
        '/facebook',
        '/x',
        '/snap',
        '/tiktok',
        '/youtube',
        '/movie',
        '/setcoin',
        '/setchain',
      ];
      let uidSeq = -990100;
      for (const cmdText of batchCommands) {
        const beforeLen = dryRunCapture.messages.length;
        const out = await handleTelegramCommandUpdate({
          updateId: uidSeq--,
          message: {
            message_id: Math.abs(uidSeq),
            date: nowTs,
            chat: { id: 70000001, type: 'private' },
            from: { id: 70000001, is_bot: false, first_name: 'Krish' },
            text: cmdText,
          },
          ensureGroupRegistered: async () => null,
        });
        assert.equal(out.handled, true, `Expected handled=true for ${cmdText}`);
        assert.equal(
          dryRunCapture.messages.length > beforeLen,
          true,
          `Expected a real reply sent for ${cmdText}`
        );
      }
    }
  );
});

test('KRISH PRO Kawaii Redesign: Cute formatting, secret sanitization, 15-category directory, 80 Section 3 commands, interactive callbacks & rate guard', async () => {
  const {
    ALL_BOT_COMMAND_NAMES,
  } = await import('../src/server/bot-registry.ts');
  const {
    formatKawaiiCard,
    formatKawaiiErrorCard,
    formatKawaiiProfilePanel,
    formatKawaiiSuccessCard,
    sanitizeTelegramErrorReason,
    wrapLegacyReplyInKawaiiFrame,
  } = await import('../src/server/bot-reply-formatter.ts');
  const {
    DIRECTORY_CATEGORIES,
    buildCategoryPage,
    buildDirectoryOverview,
    resolveCategoryCommands,
  } = await import('../src/server/kawaii-command-directory.ts');
  const {
    checkUserCommandRateLimit,
    handleTelegramCallbackQuery,
    handleTelegramCommandUpdate,
    resetUserCommandRateLimit,
  } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');

  // 1. Verify all 80 Section 3 commands are registered and parse cleanly
  const section3All80 = [
    'rank', 'top', 'leaderboard', 'daily', 'weekly', 'monthly', 'myrank', 'rankinfo', 'xp', 'level', 'stats',
    'id', 'info', 'profile', 'avatar', 'bio', 'setbio', 'mygroups', 'activity', 'userstats',
    'groupinfo', 'groupstats', 'groupid', 'members', 'adminlist', 'groupactivity', 'online',
    'mute', 'unmute', 'ban', 'unban', 'kick', 'promote', 'demote', 'warn', 'warnings', 'resetwarn', 'purge', 'pin', 'unpin', 'lock', 'unlock',
    'setwelcome', 'welcome', 'setgoodbye', 'goodbye',
    'coin', 'dice', '8ball', 'quiz', 'trivia', 'guess', 'wordgame', 'compliment', 'roast', 'joke', 'quote', 'couple',
    'ping', 'status', 'start', 'help', 'feedback', 'report',
    'replyinfo', 'calc', 'translate', 'weather', 'time', 'qr',
    'ai', 'ask', 'explain', 'summarize', 'rewrite',
    'autoreply', 'antispam', 'antiflood', 'autoapprove', 'automod',
  ];
  for (const cmd of section3All80) {
    assert.equal(ALL_BOT_COMMAND_NAMES.has(cmd), true, `Missing Section 3 command /${cmd}`);
    assert.equal(parseTelegramCommand(`/${cmd}`)?.command, cmd);
  }

  // 2. Verify Cute Kawaii design tokens & secret sanitization
  const card = formatKawaiiCard({
    title: 'TEST CARD',
    lines: ['Sample detail line'],
  });
  assert.ok(card.includes('<blockquote>'));
  assert.ok(card.includes('╭━━━〔'));
  assert.ok(card.includes('୨୧'));
  assert.ok(card.includes('♡'));
  assert.ok(card.includes('✧'));
  assert.ok(card.includes('꒰ঌ ♡ KRISH GROUP RANKING PRO ♡ ໒꒱'));

  const okCard = formatKawaiiSuccessCard({
    action: 'SAVED',
    details: ['Updated rule'],
  });
  assert.ok(okCard.includes('╭━━〔 💗 SUCCESS 💗 〕━━╮'));

  const profCard = formatKawaiiProfilePanel({
    name: 'Krish User',
    userId: '12345',
    rank: 'Gold Tier',
    level: 5,
    xp: 1200,
    expandableLines: ['History line 1'],
  });
  assert.ok(profCard.includes('<blockquote expandable>'));
  assert.ok(profCard.includes('YOUR PROFILE'));

  const sanitized = sanitizeTelegramErrorReason(
    'Failed for token 123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ12345 and AIzaSyDummySecretKeyValue1234567890 at postgresql://user:pass@localhost:5432/db\nstack line'
  );
  assert.equal(sanitized.includes('ABCDEFGHIJKLMNOPQRSTUVWXYZ12345'), false);
  assert.equal(sanitized.includes('AIzaSyDummySecretKeyValue'), false);
  assert.equal(sanitized.includes('postgresql://'), false);
  assert.equal(sanitized.includes('stack line'), false);

  const errCard = formatKawaiiErrorCard({
    commandName: 'ban',
    reason: 'Missing admin permission',
    permission: 'Group Admin',
  });
  assert.ok(errCard.includes('╭━━〔 ⚠️ ERROR ⚠️ 〕━━╮'));
  assert.ok(errCard.includes('Group Admin'));

  const wrappedLegacy = wrapLegacyReplyInKawaiiFrame('✅ <b>Saved cleanly!</b>');
  assert.ok(wrappedLegacy.includes('╭━━〔 💗 SUCCESS 💗 〕━━╮'));
  assert.ok(wrappedLegacy.includes('Saved cleanly!'));

  // 3. Verify 16-Category Directory has all 16 categories and ONLY real registered commands
  assert.equal(DIRECTORY_CATEGORIES.length, 16);
  for (const cat of DIRECTORY_CATEGORIES) {
    const resolved = resolveCategoryCommands(cat);
    assert.ok(resolved.length > 0, `Category ${cat.title} must resolve at least 1 command`);
    for (const spec of resolved) {
      assert.equal(
        ALL_BOT_COMMAND_NAMES.has(spec.command),
        true,
        `Directory category ${cat.title} leaked unregistered command /${spec.command}`
      );
    }
  }
  const dirOverview = buildDirectoryOverview({ botUsername: 'cchatfightbot', isOwnerOrAdmin: false });
  assert.ok(dirOverview.text.includes('16-Category Command Directory'));
  assert.ok(dirOverview.text.includes(String(ALL_BOT_COMMAND_NAMES.size)));
  assert.ok(JSON.stringify(dirOverview.replyMarkup).includes('dir:cat:0:1'));
  const cat0Page = buildCategoryPage({ catIndex: 0, page: 1, isOwnerOrAdmin: false });
  assert.ok(cat0Page.text.includes('1. RANKING &amp; LEADERBOARD'));
  assert.ok(JSON.stringify(cat0Page.replyMarkup).includes('✧ Next'));
  assert.ok(JSON.stringify(cat0Page.replyMarkup).includes('୨୧ Back'));
  assert.ok(JSON.stringify(cat0Page.replyMarkup).includes('Close'));

  // 4. Rate limiter unit verification
  const rateUid = 888999777;
  resetUserCommandRateLimit(rateUid);
  for (let i = 0; i < 15; i++) {
    assert.equal(checkUserCommandRateLimit(rateUid).allowed, true);
  }
  const blockedRate = checkUserCommandRateLimit(rateUid);
  assert.equal(blockedRate.allowed, false);
  assert.ok(blockedRate.retryAfterSeconds >= 1);
  resetUserCommandRateLimit(rateUid);

  // 5. Dispatch /start, /help, /menu, /profile, new commands & callbacks in dry-run capture mode
  const dryRunCapture = {
    messages: [] as Array<{ chatId: number | string; text: string }>,
    simulatedMemberStatus: 'member' as const,
  };
  await runWithBotContext(
    {
      isClone: false,
      botId: null,
      telegramBotId: null,
      username: 'cchatfightbot',
      firstName: 'KRISH BOT',
      displayName: 'KRISH BOT',
      rawToken: '123456:TEST_TOKEN',
      ownerUid: null,
      ownerTelegramId: '70000001',
      cloneAdminTelegramIds: [],
      welcomeMessage: '',
      broadcastFooter: '',
      allowGroupBroadcast: true,
      allowChannelBroadcast: true,
      maintenanceEnabled: false,
      maintenanceMessage: '',
      enabledModules: DEFAULT_CLONE_MODULES,
      dryRunCapture,
    },
    async () => {
      const nowTs = Math.floor(Date.now() / 1000);
      const fakeGroup = {
        id: 1,
        telegramChatId: '-100777888',
        title: 'Kawaii Test Group',
        username: 'kawaiitestgroup',
        isActive: true,
        isVerified: true,
        allTimeScore: '100',
        allTimeRank: 1,
        memberCount: 25,
        totalVerifiedEvents: 10,
        totalVerifiedJoins: 2,
        botStatus: 'administrator',
        registeredByUid: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        countryCode: null,
        description: null,
        inviteLink: null,
        lastVerifiedAt: new Date(),
      } as never;

      for (const [idx, cmdText] of ['/start', '/help', '/help ranking', '/menu', '/profile', '/rankinfo', '/groupid', '/coin', '/8ball Will we succeed?', '/time'].entries()) {
        const before = dryRunCapture.messages.length;
        const out = await handleTelegramCommandUpdate({
          updateId: -995000 - idx,
          message: {
            message_id: 300 + idx,
            date: nowTs,
            chat: { id: 70000002, type: 'private' },
            from: { id: 70000002, is_bot: false, first_name: 'KawaiiMember' },
            text: cmdText,
          },
          ensureGroupRegistered: async () => fakeGroup,
        });
        assert.equal(out.handled, true, `Expected handled=true for ${cmdText}`);
        assert.ok(dryRunCapture.messages.length > before, `Expected reply for ${cmdText}`);
        const sentText = dryRunCapture.messages.at(-1)?.text || '';
        assert.ok(sentText.includes('<blockquote>'), `Expected blockquote framing for ${cmdText}`);
      }

      // Test /replyinfo without a replied message returns standard error card
      await handleTelegramCommandUpdate({
        updateId: -995100,
        message: {
          message_id: 400,
          date: nowTs,
          chat: { id: 70000002, type: 'private' },
          from: { id: 70000002, is_bot: false, first_name: 'KawaiiMember' },
          text: '/replyinfo',
        },
        ensureGroupRegistered: async () => null,
      });
      assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('╭━━〔 ⚠️ ERROR ⚠️ 〕━━╮'));

      // Test non-admin permission check on kui:settings in group context
      const settingsDenied = await handleTelegramCallbackQuery(-995200, {
        id: 'cb_test_1',
        from: { id: 70000099, is_bot: false, first_name: 'NormalMember' },
        message: {
          message_id: 401,
          chat: { id: -100777888, type: 'supergroup', title: 'Kawaii Test Group' },
        },
        data: 'kui:settings',
      });
      assert.equal(settingsDenied.handled, true);
      assert.equal(settingsDenied.reason, 'kui_settings_permission_denied');

      // Test directory navigation & close callbacks
      const catNav = await handleTelegramCallbackQuery(-995201, {
        id: 'cb_test_2',
        from: { id: 70000002, is_bot: false, first_name: 'KawaiiMember' },
        message: {
          message_id: 402,
          chat: { id: 70000002, type: 'private' },
        },
        data: 'dir:cat:1:1',
      });
      assert.equal(catNav.handled, true);
      assert.equal(catNav.reason, 'dir_cat_profile');

      const closeRes = await handleTelegramCallbackQuery(-995202, {
        id: 'cb_test_3',
        from: { id: 70000002, is_bot: false, first_name: 'KawaiiMember' },
        message: {
          message_id: 403,
          chat: { id: 70000002, type: 'private' },
        },
        data: 'kui:close',
      });
      assert.equal(closeRes.handled, true);
      assert.equal(closeRes.reason, 'kui_closed');
    }
  );
});

test('KRISH PRO Upgrade: Personalized /start banner, 8 menu panels, Section 3 completeness, Pet & Garden DB flow, /wordchain routing & duplicate guard', async () => {
  const { ALL_BOT_COMMAND_NAMES } = await import('../src/server/bot-registry.ts');
  const { ALWAYS_OPEN_ENTRY_COMMANDS } = await import('../src/server/paid-membership.ts');
  const {
    formatKawaiiDeniedCard,
    formatKawaiiProcessingCard,
  } = await import('../src/server/bot-reply-formatter.ts');
  const { START_INLINE_KEYBOARD } = await import('../src/server/promo-start-manager.ts');
  const { handleTelegramCallbackQuery, handleTelegramCommandUpdate } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');

  // 1. Verify all Section 3 required commands exist in registry
  const requiredSection3 = [
    // AI Assistant
    'ai', 'ask', 'translate', 'summarize', 'chat', 'clearai',
    // Games
    'quiz', 'trivia', 'wordgame', 'wordchain', 'riddle', 'tictactoe', 'hangman', 'dailychallenge',
    // Ranking
    'rank', 'top', 'leaderboard', 'daily', 'weekly', 'monthly', 'level', 'xp', 'profile',
    // Group Stats
    'stats', 'groupinfo', 'members', 'activity', 'activeusers', 'growth',
    // Message Tools
    'id', 'info', 'msginfo', 'searchmsg', 'editmsg', 'delmsg', 'msgstats', 'pin', 'unpin',
    // Group Management
    'ban', 'unban', 'mute', 'unmute', 'kick', 'promote', 'demote', 'adminlist',
    'rules', 'setrules', 'welcome', 'goodbye', 'antiflood', 'lock', 'unlock',
    // Pet & Garden
    'pet', 'adopt', 'feed', 'playpet', 'petprofile', 'garden', 'plant', 'harvest',
    // Bot Information
    'help', 'commands', 'about', 'ping', 'uptime', 'version', 'feedback',
  ];
  for (const cmd of requiredSection3) {
    assert.equal(ALL_BOT_COMMAND_NAMES.has(cmd), true, `Missing required Section 3 command /${cmd}`);
  }

  // Verify free-access policy includes public member features
  for (const freeCmd of ['pet', 'adopt', 'feed', 'playpet', 'petprofile', 'garden', 'plant', 'harvest', 'ai', 'ask', 'translate', 'wordchain', 'tictactoe', 'about', 'uptime']) {
    assert.equal(ALWAYS_OPEN_ENTRY_COMMANDS.has(freeCmd), true, `Expected /${freeCmd} in ALWAYS_OPEN_ENTRY_COMMANDS`);
  }

  // 2. Verify exact 12 Anime World Home Menu inline buttons
  const buttonTexts = START_INLINE_KEYBOARD.inline_keyboard.flat().map((b) => b.text);
  assert.deepEqual(buttonTexts, [
    '🏆 Rankings',
    '👥 Members',
    '🎮 Games',
    '💰 Economy',
    '🤖 AI Center',
    '🔍 Search',
    '📢 Promotion',
    '📊 Analytics',
    '🌸 Achievements',
    '⚙️ Settings',
    '📚 All Commands',
    '🆘 Help',
  ]);

  // 3. Verify Denied & Processing response cards
  const deniedCard = formatKawaiiDeniedCard({
    commandName: 'ban',
    reason: 'Standard members cannot ban users.',
    permission: 'Group Administrator',
  });
  assert.ok(deniedCard.includes('╭━━〔 🔒 ACCESS DENIED 🔒 〕━━╮'));
  assert.ok(deniedCard.includes('Group Administrator'));

  const procCard = formatKawaiiProcessingCard({
    task: 'AI Image Studio',
    details: 'Generating artwork...',
  });
  assert.ok(procCard.includes('╭━━〔 ✨ PROCESSING ✨ 〕━━╮'));
  assert.ok(procCard.includes('Generating artwork...'));

  // 4. Live Dry-Run Integration: Personalized /start Banner, 8-button Navigation, /wordchain unshadowed, and Pet & Garden persistence
  const dryRunCapture = {
    messages: [] as Array<{ chatId: number | string; text: string }>,
    simulatedMemberStatus: 'member' as const,
  };
  const testUid = 79901234;
  const testUidStr = String(testUid);
  const nowTs = Math.floor(Date.now() / 1000);
  const { eq, inArray } = await import('drizzle-orm');
  const { db } = await import('../src/db/index.ts');
  const { systemSettings, tgPlayableGames, tgUserProfiles } = await import('../src/db/schema.ts');

  const cleanupTestUid = async () => {
    await db
      .delete(systemSettings)
      .where(inArray(systemSettings.settingKey, [`pet_profile:${testUidStr}`, `garden_plot:${testUidStr}`]))
      .catch(() => {});
    await db.delete(tgPlayableGames).where(eq(tgPlayableGames.chatId, testUidStr)).catch(() => {});
    await db.delete(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, testUidStr)).catch(() => {});
  };

  await cleanupTestUid();
  try {
    await runWithBotContext(
    {
      isClone: false,
      botId: null,
      telegramBotId: null,
      username: 'cchatfightbot',
      firstName: 'KRISH BOT',
      displayName: 'KRISH BOT',
      rawToken: '123456:TEST_TOKEN',
      ownerUid: null,
      ownerTelegramId: '70000001',
      cloneAdminTelegramIds: [],
      welcomeMessage: '',
      broadcastFooter: '',
      allowGroupBroadcast: true,
      allowChannelBroadcast: true,
      maintenanceEnabled: false,
      maintenanceMessage: '',
      enabledModules: DEFAULT_CLONE_MODULES,
      dryRunCapture,
    },
    async () => {
      // Personalized /start welcome banner check
      const startRes = await handleTelegramCommandUpdate({
        updateId: -996001,
        message: {
          message_id: 9001,
          date: nowTs,
          chat: { id: testUid, type: 'private' },
          from: { id: testUid, is_bot: false, first_name: 'Sakura', last_name: 'Chan' },
          text: '/start',
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(startRes.handled, true);
      const startMsg = dryRunCapture.messages.at(-1)?.text || '';
      assert.ok(startMsg.includes('[PHOTO_BUFFER]'), 'Expected generated /start welcome banner photo');
      assert.ok(startMsg.includes('KRISH GROUP RANKING PRO'));
      assert.ok(startMsg.includes('WELCOME TO KRISH WORLD'));
      assert.ok(startMsg.includes('Sakura Chan'));
      assert.ok(startMsg.includes('FunVerse Points'));

      // Menu Category Callbacks
      for (const cbData of ['menu_cat:funverse', 'menu_cat:games', 'menu_cat:metaverse', 'menu_cat:pet', 'menu_cat:garden', 'menu_cat:rewards']) {
        const res = await handleTelegramCallbackQuery(-996100, {
          id: `cb_${cbData}`,
          from: { id: testUid, is_bot: false, first_name: 'Sakura' },
          message: { message_id: 9010, chat: { id: testUid, type: 'private' } },
          data: cbData,
        });
        assert.equal(res.handled, true, `Callback ${cbData} should be handled`);
      }

      // Duplicate callback guard test (same callback id)
      const dupRes = await handleTelegramCallbackQuery(-996101, {
        id: 'cb_menu_cat:funverse',
        from: { id: testUid, is_bot: false, first_name: 'Sakura' },
        message: { message_id: 9010, chat: { id: testUid, type: 'private' } },
        data: 'menu_cat:funverse',
      });
      assert.equal(dupRes.handled, true);
      assert.equal(dupRes.reason, 'duplicate_callback_ignored');

      // /wordchain must route to real bot-ultimate-games handler (NOT dropped by word-games-module)
      const wcRes = await handleTelegramCommandUpdate({
        updateId: -996200,
        message: {
          message_id: 9020,
          date: nowTs,
          chat: { id: testUid, type: 'private' },
          from: { id: testUid, is_bot: false, first_name: 'Sakura' },
          text: '/wordchain',
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(wcRes.handled, true);
      assert.ok(
        (dryRunCapture.messages.at(-1)?.text || '').toLowerCase().includes('word chain'),
        'Expected /wordchain to launch real Word Chain duel'
      );

      // /wordsearch & /spellbee handlers
      for (const wordCmd of ['/wordsearch', '/spellbee', '/wordhint']) {
        const wRes = await handleTelegramCommandUpdate({
          updateId: -996210,
          message: {
            message_id: 9025,
            date: nowTs,
            chat: { id: testUid, type: 'private' },
            from: { id: testUid, is_bot: false, first_name: 'Sakura' },
            text: wordCmd,
          },
          ensureGroupRegistered: async () => null,
        });
        assert.equal(wRes.handled, true, `Expected ${wordCmd} to handle cleanly`);
      }

      // Pet & Garden lifecycle (/adopt -> /petprofile -> /plant -> /garden)
      const adoptRes = await handleTelegramCommandUpdate({
        updateId: -996300,
        message: {
          message_id: 9030,
          date: nowTs,
          chat: { id: testUid, type: 'private' },
          from: { id: testUid, is_bot: false, first_name: 'Sakura' },
          text: '/adopt cat MochiTest',
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(adoptRes.handled, true);
      assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('MochiTest'));

      const profileRes = await handleTelegramCommandUpdate({
        updateId: -996301,
        message: {
          message_id: 9031,
          date: nowTs,
          chat: { id: testUid, type: 'private' },
          from: { id: testUid, is_bot: false, first_name: 'Sakura' },
          text: '/petprofile',
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(profileRes.handled, true);
      assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('Starlight Neko'));

      const plantRes = await handleTelegramCommandUpdate({
        updateId: -996302,
        message: {
          message_id: 9032,
          date: nowTs,
          chat: { id: testUid, type: 'private' },
          from: { id: testUid, is_bot: false, first_name: 'Sakura' },
          text: '/plant clover',
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(plantRes.handled, true);
      assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('Lucky Clover'));
    }
  );
  } finally {
    await cleanupTestUid();
  }
});

test('Unified Economy & Combat: /balance, /bal, /kill safe deprecation, and /give atomic PostgreSQL ledger behavior', async () => {
  const cryptoMod = await import('crypto');
  const { eq, inArray, or } = await import('drizzle-orm');
  const { db } = await import('../src/db/index.ts');
  const { tgEconomyTransactions, tgUserProfiles, walletLedgerEntries } = await import('../src/db/schema.ts');
  const { handleTelegramCommandUpdate } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');

  const suffix = cryptoMod.randomInt(100000, 999999);
  const killerUid = 980000000 + suffix;
  const targetUid = 981000000 + suffix;
  const killerIdStr = String(killerUid);
  const targetIdStr = String(targetUid);
  const killerUsername = `jerry_test_${suffix}`;
  const targetUsername = `babel_test_${suffix}`;
  const nowTs = Math.floor(Date.now() / 1000);

  const dryRunCapture = {
    messages: [] as Array<{ chatId: number | string; text: string }>,
    simulatedMemberStatus: 'member' as const,
  };

  try {
    await db.insert(tgUserProfiles).values([
      {
        telegramUserId: killerIdStr,
        username: killerUsername,
        firstName: 'JerryTest',
        coins: 5000,
        xp: 460,
        level: 4,
      },
      {
        telegramUserId: targetIdStr,
        username: targetUsername,
        firstName: 'BabelTest',
        coins: 1200,
        xp: 120,
        level: 2,
      },
    ]);

    await runWithBotContext(
      {
        isClone: false,
        botId: null,
        telegramBotId: null,
        username: 'cchatfightbot',
        firstName: 'KRISH BOT',
        displayName: 'KRISH BOT',
        rawToken: '123456:TEST_TOKEN',
        ownerUid: null,
        ownerTelegramId: '70000001',
        cloneAdminTelegramIds: [],
        welcomeMessage: '',
        broadcastFooter: '',
        allowGroupBroadcast: true,
        allowChannelBroadcast: true,
        maintenanceEnabled: false,
        maintenanceMessage: '',
        enabledModules: DEFAULT_CLONE_MODULES,
        dryRunCapture,
      },
      async () => {
        let uid = -995000 - suffix;
        const sendCmd = async (
          from: { id: number; first_name: string; username?: string },
          text: string,
          replyTo?: { id: number; is_bot?: boolean; first_name: string; username?: string }
        ) => {
          const out = await handleTelegramCommandUpdate({
            updateId: uid--,
            message: {
              message_id: Math.abs(uid),
              date: nowTs,
              chat: { id: -100998877, type: 'supergroup', title: 'Economy Repair Test' },
              from: { ...from, is_bot: false },
              text,
              reply_to_message: replyTo
                ? {
                    message_id: Math.abs(uid) - 1,
                    from: { is_bot: false, ...replyTo },
                    text: 'hello',
                  }
                : undefined,
            },
            ensureGroupRegistered: async () => null,
          });
          return { out, reply: dryRunCapture.messages.at(-1)?.text || '' };
        };

        // 1. Live /balance, /bal, /wallet, /mybalance exact WALLET PROFILE format
        const bal1 = await sendCmd({ id: killerUid, first_name: 'JerryTest', username: killerUsername }, '/balance');
        assert.equal(bal1.out.handled, true);
        assert.ok(bal1.reply.includes('𝐖𝐀𝐋𝐋𝐄𝐓 𝐏𝐑𝐎𝐅𝐈𝐋𝐄'));
        assert.ok(bal1.reply.includes('Current Balance: <b>$5,000</b>'));
        assert.ok(bal1.reply.includes('Level 4'));
        assert.ok(bal1.reply.includes('Your wallet is updated from live database records.'));

        for (const alias of ['/bal', '/wallet', '/mybalance']) {
          const aliasRes = await sendCmd({ id: killerUid, first_name: 'JerryTest', username: killerUsername }, alias);
          assert.equal(aliasRes.out.handled, true);
          assert.equal(aliasRes.reply, bal1.reply, `${alias} must match /balance live snapshot identically`);
        }

        // 2. /kill safely deprecated in favor of /duel without modifying balances
        const killNotice = await sendCmd(
          { id: killerUid, first_name: 'JerryTest', username: killerUsername },
          `/kill @${targetUsername}`
        );
        assert.equal(killNotice.out.handled, true);
        assert.ok(killNotice.reply.includes('/duel'));
        assert.equal(killNotice.out.reason, 'kill_deprecated_use_duel');

        // 3. /give validations (negative, zero, insufficient, self, bot)
        const giveNeg = await sendCmd({ id: killerUid, first_name: 'JerryTest', username: killerUsername }, `/give @${targetUsername} -50`);
        assert.ok(giveNeg.reply.toLowerCase().includes('positive'));

        const giveSelf = await sendCmd({ id: killerUid, first_name: 'JerryTest', username: killerUsername }, `/give @${killerUsername} 100`);
        assert.ok(giveSelf.reply.toLowerCase().includes('yourself'));

        const giveBot = await sendCmd(
          { id: killerUid, first_name: 'JerryTest', username: killerUsername },
          '/give 100',
          { id: 999888777, is_bot: true, first_name: 'BotTarget' }
        );
        assert.ok(giveBot.reply.toLowerCase().includes('bot'));

        const giveTooMuch = await sendCmd({ id: killerUid, first_name: 'JerryTest', username: killerUsername }, `/give @${targetUsername} 999999`);
        assert.ok(giveTooMuch.reply.toLowerCase().includes('insufficient'));

        // 4. Successful /give @username amount + matching Give & Receive ledger rows
        const giveOk = await sendCmd({ id: killerUid, first_name: 'JerryTest', username: killerUsername }, `/give @${targetUsername} 1500`);
        assert.equal(giveOk.out.handled, true);
        assert.ok(giveOk.reply.includes('TRANSACTION COMPLETED'));
        assert.ok(giveOk.reply.includes('$5,000'));
        assert.ok(giveOk.reply.includes('$3,500'));
        assert.ok(giveOk.reply.includes('$2,700'));

        const [senderFinal, recipientFinal] = await Promise.all([
          db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, killerIdStr)).limit(1),
          db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, targetIdStr)).limit(1),
        ]);
        assert.equal(senderFinal[0].coins, 3500);
        assert.equal(senderFinal[0].xp, 465);
        assert.equal(recipientFinal[0].coins, 2700);

        // 5. Reply-based /give <amount>
        const giveReplyOk = await sendCmd(
          { id: targetUid, first_name: 'BabelTest', username: targetUsername },
          '/give 200',
          { id: killerUid, first_name: 'JerryTest', username: killerUsername }
        );
        assert.equal(giveReplyOk.out.handled, true);
        assert.ok(giveReplyOk.reply.includes('TRANSACTION COMPLETED'));
        assert.ok(giveReplyOk.reply.includes('$2,500'));
        assert.ok(giveReplyOk.reply.includes('$3,700'));
      }
    );
  } finally {
    await db.delete(walletLedgerEntries).where(inArray(walletLedgerEntries.userId, [killerIdStr, targetIdStr])).catch(() => {});
    await db
      .delete(tgEconomyTransactions)
      .where(
        or(
          inArray(tgEconomyTransactions.fromTelegramId, [killerIdStr, targetIdStr]),
          inArray(tgEconomyTransactions.toTelegramId, [killerIdStr, targetIdStr])
        )
      )
      .catch(() => {});
    await db.delete(tgUserProfiles).where(inArray(tgUserProfiles.telegramUserId, [killerIdStr, targetIdStr])).catch(() => {});
  }
});

test('sanitizeTelegramReplyMarkup enforces UTF-8 64-byte callback_data and valid URLs without breaking empty clear arrays', async () => {
  const { sanitizeTelegramReplyMarkup } = await import('../src/server/telegram.ts');

  assert.deepEqual(sanitizeTelegramReplyMarkup({ inline_keyboard: [] }), { inline_keyboard: [] });

  const longCb = 'prefix:' + '🎮'.repeat(30); // > 64 UTF-8 bytes
  const sanitized = sanitizeTelegramReplyMarkup({
    inline_keyboard: [
      [
        { text: 'Valid CB', callback_data: 'ug:new:quiz' },
        { text: 'Long CB', callback_data: longCb },
        { text: '   ', callback_data: 'empty_label' },
      ],
      [
        { text: 'Bad URL', url: 'javascript:alert(1)' },
        { text: 'Empty URL', url: '' },
        { text: 'Good TG URL', url: 'https://t.me/cchatfightbot' },
      ],
    ],
  });

  assert.ok(sanitized);
  const rows = sanitized.inline_keyboard as Array<Array<Record<string, unknown>>>;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].length, 2);
  assert.equal(rows[0][0].callback_data, 'ug:new:quiz');
  assert.ok(Buffer.byteLength(String(rows[0][1].callback_data), 'utf8') <= 64);
  assert.equal(rows[1].length, 1);
  assert.equal(rows[1][0].url, 'https://t.me/cchatfightbot');
});

test('InlineKeyboardButton callbacks: /games buttons (ug:new:*), /start menu, /quickpoll uev:close, and leaderboard Arena/AI work end-to-end', async () => {
  const cryptoMod = await import('crypto');
  const { and, eq, inArray } = await import('drizzle-orm');
  const { db } = await import('../src/db/index.ts');
  const { tgGroupEvents, tgPlayableGames, tgUserProfiles } = await import('../src/db/schema.ts');
  const {
    handleTelegramCallbackQuery,
    handleTelegramCommandUpdate,
  } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');

  const suffix = cryptoMod.randomInt(100000, 999999);
  const uid = 985000000 + suffix;
  const uidStr = String(uid);
  const testChatId = -100991100 - suffix;
  const testChatStr = String(testChatId);
  const nowTs = Math.floor(Date.now() / 1000);

  const dryRunCapture = {
    messages: [] as Array<{ chatId: number | string; text: string }>,
    simulatedMemberStatus: 'member' as const,
  };

  try {
    await runWithBotContext(
      {
        isClone: false,
        botId: null,
        telegramBotId: null,
        username: 'cchatfightbot',
        firstName: 'KRISH BOT',
        displayName: 'KRISH BOT',
        rawToken: '123456:TEST_TOKEN',
        ownerUid: null,
        ownerTelegramId: '70000001',
        cloneAdminTelegramIds: [],
        welcomeMessage: '',
        broadcastFooter: '',
        allowGroupBroadcast: true,
        allowChannelBroadcast: true,
        maintenanceEnabled: false,
        maintenanceMessage: '',
        enabledModules: DEFAULT_CLONE_MODULES,
        dryRunCapture,
      },
      async () => {
        let cbSeq = 1;
        const tapButton = async (data: string, chatId: number = uid, chatType: 'private' | 'supergroup' = 'private') => {
          const id = `cb_${suffix}_${cbSeq++}`;
          return await handleTelegramCallbackQuery(-990000 - cbSeq, {
            id,
            from: { id: uid, first_name: 'ButtonTester', username: `bt_${suffix}` },
            message: {
              message_id: 500 + cbSeq,
              chat: { id: chatId, type: chatType, title: chatType === 'private' ? undefined : 'Callback Test Group' },
            },
            data,
          });
        };

        // 1. /games quick-launch inline buttons (ug:new:quiz, ug:new:mines, ug:new:rps, ug:new:trivia)
        for (const gt of ['quiz', 'mines', 'rps', 'trivia'] as const) {
          const res = await tapButton(`ug:new:${gt}`);
          assert.equal(res.handled, true, `Expected ug:new:${gt} handled`);
          assert.equal(res.reason, `ug_new_direct:${gt}`);
        }

        // Play the newly created RPS game via inline button
        const [rpsRow] = await db
          .select()
          .from(tgPlayableGames)
          .where(and(eq(tgPlayableGames.chatId, uidStr), eq(tgPlayableGames.gameType, 'rps')))
          .limit(1);
        assert.ok(rpsRow, 'RPS game row must be persisted in tg_playable_games');
        const rpsMove = await tapButton(`ug:${rpsRow.id}:rps:rock`);
        assert.equal(rpsMove.handled, true);
        assert.equal(rpsMove.reason, 'ug_rps_done');

        // Malformed non-numeric ug gameId must safely recover without DB NaN error
        const badUg = await tapButton('ug:notanumber:ans:0');
        assert.equal(badUg.handled, true);
        assert.equal(badUg.reason, 'ug_invalid_game_id');

        // 2. /start 8-button category callbacks & navigation
        for (const [btnData, expectedReason] of [
          ['menu_cat:funverse', 'menu_cat_funverse'],
          ['menu_cat:games', 'menu_cat_games'],
          ['menu_cat:metaverse', 'menu_cat_metaverse'],
          ['menu_cat:pet', 'menu_cat_pet'],
          ['kui:grprank', 'kui_grprank_viewed'],
          ['menu_cat:rewards', 'menu_cat_rewards'],
          ['dir:home', 'dir_home_viewed'],
          ['dir:cat:0:1', 'dir_cat_ranking'],
          ['start_view', 'start_callback_viewed'],
          ['kui:settings', 'kui_settings_dm_view'],
        ] as const) {
          const out = await tapButton(btnData);
          assert.equal(out.handled, true, `Callback ${btnData} should be handled`);
          assert.equal(out.reason, expectedReason);
        }

        // 3. Leaderboard Arena & AI Summary buttons actually render real output
        const arenaRes = await tapButton('arena:home');
        assert.equal(arenaRes.handled, true);
        assert.equal(arenaRes.reason, 'arena_opened');
        assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('KRISH RANKING ARENA PODIUM'));

        const aiLbRes = await tapButton('ai:summary:leaderboard');
        assert.equal(aiLbRes.handled, true);
        assert.equal(aiLbRes.reason, 'ai_summary_activated');
        assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('LIVE LEADERBOARD AI INSIGHTS'));

        // 4. /quickpoll uev:vote & uev:close button
        const pollCmd = await handleTelegramCommandUpdate({
          updateId: -992001 - suffix,
          message: {
            message_id: 777,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: 'Poll Test Group' },
            from: { id: uid, is_bot: false, first_name: 'ButtonTester' },
            text: '/quickpoll Enable night quiz?',
          },
          ensureGroupRegistered: async () => null,
        });
        assert.equal(pollCmd.handled, true);

        const [pollRow] = await db
          .select()
          .from(tgGroupEvents)
          .where(eq(tgGroupEvents.chatId, testChatStr))
          .limit(1);
        assert.ok(pollRow);

        const voteRes = await tapButton(`uev:vote:${pollRow.id}:0`, testChatId, 'supergroup');
        assert.equal(voteRes.handled, true);
        assert.equal(voteRes.reason, 'uev_voted');

        const closeRes = await tapButton(`uev:close:${pollRow.id}`, testChatId, 'supergroup');
        assert.equal(closeRes.handled, true);
        assert.equal(closeRes.reason, 'uev_closed_by_actor');

        const [closedPoll] = await db
          .select()
          .from(tgGroupEvents)
          .where(eq(tgGroupEvents.id, pollRow.id))
          .limit(1);
        assert.equal(closedPoll.status, 'closed');
      }
    );
  } finally {
    await db.delete(tgPlayableGames).where(eq(tgPlayableGames.chatId, uidStr)).catch(() => {});
    await db.delete(tgGroupEvents).where(eq(tgGroupEvents.chatId, testChatStr)).catch(() => {});
    await db.delete(tgUserProfiles).where(inArray(tgUserProfiles.telegramUserId, [uidStr])).catch(() => {});
  }
});

test('Translation System: real translation provider, /tr, /translate, /trlang, /detectlang, entity preservation, and tr:to callback', async () => {
  const cryptoMod = await import('crypto');
  const { eq } = await import('drizzle-orm');
  const { db } = await import('../src/db/index.ts');
  const { tgUserProfiles } = await import('../src/db/schema.ts');
  const { handleTelegramCallbackQuery, handleTelegramCommandUpdate } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');
  const {
    buildTranslationTargetKeyboard,
    extractTranslateTargetAndText,
    formatKawaiiTranslationError,
    translateTextSmart,
  } = await import('../src/server/translate-helper.ts');

  // 1. Parser checks: explicit lang vs ambiguous English stopwords
  const parsedHi = extractTranslateTargetAndText({
    args: ['hi', 'Hello', '@krish', '🔥'],
    rawArgsText: 'hi Hello @krish 🔥',
  });
  assert.equal(parsedHi.explicitLang, true);
  assert.equal(parsedHi.targetLang, 'hi');
  assert.equal(parsedHi.sourceText, 'Hello @krish 🔥');

  const parsedStopword = extractTranslateTargetAndText({
    args: ['it', 'is', 'a', 'sunny', 'day'],
    rawArgsText: 'it is a sunny day',
  });
  assert.equal(parsedStopword.explicitLang, false);
  assert.equal(parsedStopword.sourceText, 'it is a sunny day');

  const parsedExplicitPrefix = extractTranslateTargetAndText({
    args: ['to:it', 'Good', 'morning'],
    rawArgsText: 'to:it Good morning',
  });
  assert.equal(parsedExplicitPrefix.explicitLang, true);
  assert.equal(parsedExplicitPrefix.targetLang, 'it');
  assert.equal(parsedExplicitPrefix.sourceText, 'Good morning');

  // 2. Sanitized error formatting must never leak keys
  const errCard = formatKawaiiTranslationError('API error AIzaSyFakeKey1234567890 at ?key=secret123');
  assert.ok(!errCard.includes('AIzaSyFakeKey1234567890'));
  assert.ok(!errCard.includes('secret123'));
  assert.ok(errCard.includes('╭━━━〔 ୨୧ KRISH GROUP ୨୧ 〕━━━╮'));

  // 3. Real provider end-to-end Telegram command tests
  const suffix = cryptoMod.randomInt(100000, 999999);
  const uid = 986000000 + suffix;
  const uidStr = String(uid);
  const nowTs = Math.floor(Date.now() / 1000);
  const dryRunCapture = {
    messages: [] as Array<{ chatId: number | string; text: string }>,
    simulatedMemberStatus: 'member' as const,
  };

  try {
    const liveTr = await translateTextSmart({
      sourceText: 'Hello @krish_dev! Welcome to our group 🎉',
      targetLang: 'hi',
      explicitLang: true,
    });
    assert.equal(liveTr.ok, true, `Expected real translation to succeed, got: ${liveTr.error}`);
    assert.ok(liveTr.translated && liveTr.translated.includes('@krish_dev'));
    assert.ok(liveTr.translated.includes('🎉'));

    await runWithBotContext(
      {
        isClone: false,
        botId: null,
        telegramBotId: null,
        username: 'cchatfightbot',
        firstName: 'KRISH BOT',
        displayName: 'KRISH BOT',
        rawToken: '123456:TEST_TOKEN',
        ownerUid: null,
        ownerTelegramId: '70000001',
        cloneAdminTelegramIds: [],
        welcomeMessage: '',
        broadcastFooter: '',
        allowGroupBroadcast: true,
        allowChannelBroadcast: true,
        maintenanceEnabled: false,
        maintenanceMessage: '',
        enabledModules: DEFAULT_CLONE_MODULES,
        dryRunCapture,
      },
      async () => {
        const commandsToTest = [
          '/tr hi Good morning @alex! 🌟',
          '/translate es Hello my friend, how are you?',
          '/trlang fr Welcome to KRISH GROUP!',
          '/detectlang Aaj mausam bahut accha hai 😊',
        ];
        let seq = 1;
        for (const cmdText of commandsToTest) {
          const res = await handleTelegramCommandUpdate({
            updateId: -998000 - suffix - seq++,
            message: {
              message_id: 800 + seq,
              date: nowTs,
              chat: { id: uid, type: 'private' },
              from: { id: uid, is_bot: false, first_name: 'TranslateTester' },
              text: cmdText,
            },
            ensureGroupRegistered: async () => null,
          });
          assert.equal(res.handled, true, `Command ${cmdText} should be handled`);
          const cardText = dryRunCapture.messages.at(-1)?.text || '';
          assert.ok(cardText.includes('╭━━━〔 ୨୧ KRISH GROUP ୨୧ 〕━━━╮'), `Missing header for ${cmdText}`);
          assert.ok(cardText.includes('Translation completed successfully.'), `Missing success line for ${cmdText}`);
          assert.ok(cardText.includes('Original:'), `Missing Original field for ${cmdText}`);
          assert.ok(cardText.includes('Translated:'), `Missing Translated field for ${cmdText}`);
          assert.ok(cardText.includes('Language:'), `Missing Language field for ${cmdText}`);
          assert.ok(cardText.includes('꒰ঌ ♡ KRISH GROUP RANKING PRO ♡ ໒꒱'), `Missing footer for ${cmdText}`);
        }

        // 4. Inline target-language switch button (tr:to:es:<token>)
        const kb = buildTranslationTargetKeyboard({
          sourceText: 'Good evening @alex! Have a great night 🌙',
          currentTargetLang: 'en',
        });
        const esBtn = kb.inline_keyboard.flat().find((b) => b.callback_data.startsWith('tr:to:es:'));
        assert.ok(esBtn, 'Expected Spanish quick-switch callback button');
        const cbRes = await handleTelegramCallbackQuery(-998500 - suffix, {
          id: `cb_tr_${suffix}`,
          from: { id: uid, first_name: 'TranslateTester' },
          message: {
            message_id: 950,
            chat: { id: uid, type: 'private' },
          },
          data: esBtn.callback_data,
        });
        assert.equal(cbRes.handled, true);
        assert.equal(cbRes.reason, 'tr_switched:es');
        const updatedCard = dryRunCapture.messages.at(-1)?.text || '';
        assert.ok(updatedCard.includes('→ Spanish'), 'Expected callback edit to show Spanish target');
        assert.ok(updatedCard.includes('@alex'), 'Expected callback edit to preserve @alex');
      }
    );
  } finally {
    await db.delete(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, uidStr)).catch(() => {});
  }
});

test('All 52 Member Approval, Secret Number Event, and Ultimate Arena/Analytics commands are registered in BOT_COMMAND_REGISTRY', async () => {
  const { ALL_BOT_COMMAND_NAMES } = await import('../src/server/bot-registry.ts');
  const expected52 = [
    'approve', 'unapprove', 'approved', 'unapproveall', 'approval',
    'g', 'eventinfo', 'eventstatus', 'eventhistory', 'eventleaderboard', 'startevent', 'stopevent', 'cancelled',
    'toplanguages', 'userrank', 'wrapped', 'directory', 'discover', 'searchgroups',
    'arena', 'seasons', 'missions', 'dailymission', 'weeklychest', 'xpvault', 'trophies', 'rivals', 'streakfreeze', 'streakrescue',
    'catchup', 'recap', 'recentrecaps', 'aisummary', 'aipersona', 'aiinsights',
    'groupstudio', 'topicrank', 'milestones', 'autogoals', 'managedchannels',
    'explore', 'search', 'randomgroup', 'myexplorer', 'explorerprogress',
    'aipass', 'arenapass', 'networkpro', 'gift', 'referrals', 'spotlight', 'pool',
  ];
  for (const cmd of expected52) {
    assert.equal(ALL_BOT_COMMAND_NAMES.has(cmd), true, `Expected /${cmd} to be registered in BOT_COMMAND_REGISTRY`);
  }
});

test('Visual Report Cards: all 8 sharp SVG->PNG generators render valid PNGs with exact dimensions (1080x1920 Wrapped)', async () => {
  const sharpMod = await import('sharp');
  const sharp = sharpMod.default;
  const {
    renderRankingsCardPng,
    renderWrappedStoryPng,
    renderTodayReportPng,
    renderUserInfoCardPng,
    renderGroupInfoCardPng,
    renderCompareCardPng,
    renderAiInsightsCardPng,
    renderSecretEventCardPng,
  } = await import('../src/server/visual-report-cards.ts');

  const cases: Array<{ name: string; width: number; height: number; run: () => Promise<Buffer> }> = [
    {
      name: 'rankings',
      width: 1200,
      height: 760,
      run: () =>
        renderRankingsCardPng({
          title: 'OVERALL LEADERBOARD',
          subtitle: 'KRISH Test Arena',
          badgeText: 'OVERALL',
          rows: [{ rank: 1, name: 'Krish Leader', subtitle: '@krish', metricValue: '1,250 msgs', metricLabel: '12d streak' }],
        }),
    },
    {
      name: 'wrapped',
      width: 1080,
      height: 1920,
      run: () =>
        renderWrappedStoryPng({
          year: 2026,
          groupTitle: 'KRISH ARENA',
          rankLabel: '#1',
          totalMessages: 4200,
          activeMembers: 85,
          totalMembers: 300,
          growthLabel: '+18% MoM',
          topContributors: [{ name: 'Alice', messages: 950 }],
          monthlyBars: [{ label: '11/26', count: 1800 }, { label: '12/26', count: 2400 }],
          popularGames: ['HANGMAN (12)'],
          peakDayLabel: '2026-12-10 (310 msgs)',
          achievements: ['Top 10 Group'],
          dataNote: 'Based on live PostgreSQL snapshots.',
        }),
    },
    {
      name: 'today',
      width: 1200,
      height: 760,
      run: () =>
        renderTodayReportPng({
          dateLabel: '2026-12-13',
          scopeTitle: 'KRISH Test Group',
          totalMessagesToday: 312,
          activeMembersToday: 24,
          deltaLabel: '+14%',
          topLeaders: [{ rank: 1, name: 'Bob', count: 88 }],
        }),
    },
    {
      name: 'userinfo',
      width: 1200,
      height: 720,
      run: () =>
        renderUserInfoCardPng({
          displayName: 'Krish Player',
          username: 'krishplayer',
          telegramUserId: '70012345',
          rankLabel: '#4',
          level: 12,
          xp: 4800,
          coins: 9250,
          messages: 640,
          streak: 9,
          statusLabel: 'ARENA PRO',
        }),
    },
    {
      name: 'groupinfo',
      width: 1200,
      height: 720,
      run: () =>
        renderGroupInfoCardPng({
          groupTitle: 'KRISH Legends',
          username: 'krishlegends',
          chatId: '-1001999888777',
          rankLabel: '#2',
          score: 8450,
          memberCount: 1250,
          totalMessages: 29400,
          activeToday: 420,
          category: 'Gaming',
          language: 'GLOBAL',
          healthLabel: 'HEALTHY',
        }),
    },
    {
      name: 'compare',
      width: 1200,
      height: 760,
      run: () =>
        renderCompareCardPng({
          leftName: 'Alpha Squad',
          rightName: 'Beta Guild',
          leftRank: '#1',
          rightRank: '#2',
          metrics: [{ label: 'TOTAL SCORE', leftVal: '5,000', rightVal: '4,200', winner: 'left' }],
          verdictSummary: 'Alpha Squad leads by 800 score points.',
        }),
    },
    {
      name: 'aiinsights',
      width: 1200,
      height: 760,
      run: () =>
        renderAiInsightsCardPng({
          groupTitle: 'KRISH Arena',
          modelLabel: 'gemini-3.1-flash-lite',
          totalMessages: 5100,
          activeMembers: 92,
          rankLabel: '#1',
          headline: 'Engagement Diagnostic',
          bullets: ['Strong weekly retention.', 'Consistent contributor growth.'],
        }),
    },
    {
      name: 'secret_event',
      width: 1200,
      height: 700,
      run: () =>
        renderSecretEventCardPng({
          status: 'active',
          groupTitle: 'KRISH Drop Lounge',
          prizeCoins: 1456,
          xpReward: 150,
          minNumber: 100,
          maxNumber: 500,
          timeLabel: '60 minutes',
          guessCount: 0,
        }),
    },
  ];

  for (const c of cases) {
    const buf = await c.run();
    assert.ok(buf.length > 5000, `Expected non-empty PNG buffer for ${c.name}`);
    const meta = await sharp(buf).metadata();
    assert.equal(meta.format, 'png', `Expected PNG format for ${c.name}`);
    assert.equal(meta.width, c.width, `Expected width=${c.width} for ${c.name}`);
    assert.equal(meta.height, c.height, `Expected height=${c.height} for ${c.name}`);
  }
});

test('Member Approval System: /approve, /approved, /approval, /unapprove, /unapproveall strictly require Group Admin, Group Owner, or Bot Owner and persist to PostgreSQL', async () => {
  const { handleTelegramCommandUpdate } = await import('../src/server/bot-commands.ts');
  const { handleApprovalCallbackQuery, isUserApprovedInGroup } = await import('../src/server/group-approval-system.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');
  const { db } = await import('../src/db/index.ts');
  const { groupApprovals, groups } = await import('../src/db/schema.ts');
  const { eq } = await import('drizzle-orm');

  const suffix = Math.floor(Math.random() * 100000);
  const testChatId = -1009988700000 - suffix;
  const botOwnerId = 70000000 + suffix;
  const groupOwnerId = 70500000 + suffix;
  const groupAdminId = 71000000 + suffix;
  const regularMemberId = 72000000 + suffix;
  const targetUserId = 72500000 + suffix;

  const [createdGroup] = await db
    .insert(groups)
    .values({
      telegramChatId: String(testChatId),
      title: `Approval Test Group ${suffix}`,
      ownerTelegramId: String(groupOwnerId),
      isActive: true,
      rankingEnabled: true,
      memberCount: 25,
      allTimeScore: '100',
    })
    .returning();

  const dryRunCapture: {
    messages: Array<{ chatId: number | string; text: string }>;
    simulatedMemberStatus?: 'creator' | 'administrator' | 'member';
  } = {
    messages: [],
    simulatedMemberStatus: 'member',
  };

  try {
    await runWithBotContext(
      {
        isClone: false,
        botId: null,
        telegramBotId: null,
        username: 'cchatfightbot',
        firstName: 'KRISH BOT',
        displayName: 'KRISH BOT',
        rawToken: '123456:TEST_TOKEN',
        ownerUid: null,
        ownerTelegramId: String(botOwnerId),
        cloneAdminTelegramIds: [],
        welcomeMessage: '',
        broadcastFooter: '',
        allowGroupBroadcast: true,
        allowChannelBroadcast: true,
        maintenanceEnabled: false,
        maintenanceMessage: '',
        enabledModules: DEFAULT_CLONE_MODULES,
        dryRunCapture,
      },
      async () => {
        const nowTs = Math.floor(Date.now() / 1000);
        const ensureGroup = async () => createdGroup;

        // 0. Regular member (non-admin, non-group-owner, non-bot-owner) MUST be denied on ALL 5 commands + callback
        dryRunCapture.simulatedMemberStatus = 'member';
        const memberCommands = [
          `/approve ${targetUserId}`,
          `/unapprove ${targetUserId}`,
          '/approved',
          `/approval ${targetUserId}`,
          '/unapproveall confirm',
        ];
        for (let i = 0; i < memberCommands.length; i++) {
          const deniedOut = await handleTelegramCommandUpdate({
            updateId: -996900 - suffix - i,
            message: {
              message_id: 2 + i,
              date: nowTs,
              chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
              from: { id: regularMemberId, is_bot: false, first_name: 'RegularUser', username: 'regular_u' },
              text: memberCommands[i],
            },
            ensureGroupRegistered: ensureGroup,
          });
          assert.equal(deniedOut.handled, true);
          assert.equal(deniedOut.reason, 'approval_admin_only', `Regular member must be denied for ${memberCommands[i]}`);
          assert.ok(
            (dryRunCapture.messages.at(-1)?.text || '').includes('Only group admins, the group owner, or the bot owner'),
            `Expected clear denial message for ${memberCommands[i]}`
          );
        }

        const deniedCb = await handleApprovalCallbackQuery({
          id: `cb_deny_${suffix}`,
          from: { id: regularMemberId, is_bot: false, first_name: 'RegularUser' },
          data: `appr:approve:${createdGroup.id}:${targetUserId}`,
          message: {
            message_id: 99,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
          },
        });
        assert.equal(deniedCb.handled, true);
        assert.equal(deniedCb.reason, 'appr_admin_only');
        assert.equal(await isUserApprovedInGroup(testChatId, targetUserId), false);

        // 1. Group Admin (/approve via reply) is allowed
        dryRunCapture.simulatedMemberStatus = 'administrator';
        const approveOut = await handleTelegramCommandUpdate({
          updateId: -997001 - suffix,
          message: {
            message_id: 10,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
            from: { id: groupAdminId, is_bot: false, first_name: 'GroupAdmin', username: 'grpadmin' },
            reply_to_message: {
              message_id: 9,
              from: { id: targetUserId, is_bot: false, first_name: 'TrustedMember', username: `trusted_${suffix}` },
              text: 'Hello everyone',
            },
            text: '/approve',
          },
          ensureGroupRegistered: ensureGroup,
        });
        assert.equal(approveOut.handled, true);
        assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('MEMBER APPROVED'));
        assert.equal(await isUserApprovedInGroup(testChatId, targetUserId), true);

        // 2. Group Owner (/approved) is allowed even without administrator status simulation
        dryRunCapture.simulatedMemberStatus = 'member';
        const listOut = await handleTelegramCommandUpdate({
          updateId: -997002 - suffix,
          message: {
            message_id: 11,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
            from: { id: groupOwnerId, is_bot: false, first_name: 'GroupOwner' },
            text: '/approved',
          },
          ensureGroupRegistered: ensureGroup,
        });
        assert.equal(listOut.handled, true);
        assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('TrustedMember'));

        // 3. Bot Owner (/approval) is allowed even when simulatedMemberStatus is 'member'
        const checkOut = await handleTelegramCommandUpdate({
          updateId: -997003 - suffix,
          message: {
            message_id: 12,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
            from: { id: botOwnerId, is_bot: false, first_name: 'BotOwner' },
            text: `/approval ${targetUserId}`,
          },
          ensureGroupRegistered: ensureGroup,
        });
        assert.equal(checkOut.handled, true);
        assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('APPROVED'));

        // 4. Bot Owner (/unapprove) revokes approval in DB
        const unappOut = await handleTelegramCommandUpdate({
          updateId: -997004 - suffix,
          message: {
            message_id: 13,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
            from: { id: botOwnerId, is_bot: false, first_name: 'BotOwner' },
            text: `/unapprove ${targetUserId}`,
          },
          ensureGroupRegistered: ensureGroup,
        });
        assert.equal(unappOut.handled, true);
        assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('MEMBER UNAPPROVED'));
        assert.equal(await isUserApprovedInGroup(testChatId, targetUserId), false);
      }
    );
  } finally {
    await db.delete(groupApprovals).where(eq(groupApprovals.groupId, createdGroup.id)).catch(() => {});
    await db.delete(groups).where(eq(groups.id, createdGroup.id)).catch(() => {});
  }
});

test('Secret Number Event System: /startevent, /g validation, atomic winner payout & duplicate prevention, /eventstatus, /cancelled', async () => {
  const { handleTelegramCommandUpdate } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');
  const { createPool, db } = await import('../src/db/index.ts');
  const { groups, tgEconomyTransactions, tgUserProfiles } = await import('../src/db/schema.ts');
  const { eq } = await import('drizzle-orm');

  const suffix = Math.floor(Math.random() * 100000);
  const testChatId = -1009977600000 - suffix;
  const adminId = 73000000 + suffix;
  const winnerId = 74000000 + suffix;
  const runnerUpId = 75000000 + suffix;

  const [createdGroup] = await db
    .insert(groups)
    .values({
      telegramChatId: String(testChatId),
      title: `Secret Event Test Group ${suffix}`,
      isActive: true,
      rankingEnabled: true,
      memberCount: 50,
      allTimeScore: '200',
    })
    .returning();

  const dryRunCapture = {
    messages: [] as Array<{ chatId: number | string; text: string }>,
    simulatedMemberStatus: 'administrator' as const,
  };

  const pool = createPool();
  try {
    await runWithBotContext(
      {
        isClone: false,
        botId: null,
        telegramBotId: null,
        username: 'cchatfightbot',
        firstName: 'KRISH BOT',
        displayName: 'KRISH BOT',
        rawToken: '123456:TEST_TOKEN',
        ownerUid: null,
        ownerTelegramId: String(adminId),
        cloneAdminTelegramIds: [],
        welcomeMessage: '',
        broadcastFooter: '',
        allowGroupBroadcast: true,
        allowChannelBroadcast: true,
        maintenanceEnabled: false,
        maintenanceMessage: '',
        enabledModules: DEFAULT_CLONE_MODULES,
        dryRunCapture,
      },
      async () => {
        const nowTs = Math.floor(Date.now() / 1000);
        const ensureGroup = async () => createdGroup;

        // 1. /startevent 1456 100 500 60 200
        const startOut = await handleTelegramCommandUpdate({
          updateId: -996001 - suffix,
          message: {
            message_id: 20,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
            from: { id: adminId, is_bot: false, first_name: 'EventAdmin' },
            text: '/startevent 1456 100 500 60 200',
          },
          ensureGroupRegistered: ensureGroup,
        });
        assert.equal(startOut.handled, true);
        const announceText = dryRunCapture.messages.at(-1)?.text || '';
        assert.ok(announceText.includes('New event dropped'), `Expected exact announcement header, got: ${announceText}`);
        assert.ok(announceText.includes('1,456 coins'), 'Expected formatted prize 1,456 coins');
        assert.ok(announceText.includes('[ 100 ──── 500 ]'), 'Expected range [ 100 ──── 500 ]');
        assert.ok(announceText.includes('60 minutes'), 'Expected time limit 60 minutes');
        assert.ok(announceText.includes('[PHOTO_BUFFER]'), 'Expected PNG photo card delivery for /startevent');

        // Read the secret number directly from PostgreSQL (never exposed in Telegram reply!)
        const evRes = await pool.query<{ id: number; secret_number: number }>(
          `SELECT id, secret_number FROM secret_number_events WHERE telegram_chat_id = $1 AND status = 'active' LIMIT 1`,
          [String(testChatId)]
        );
        assert.equal(evRes.rows.length, 1);
        const secretNum = evRes.rows[0].secret_number;
        assert.ok(secretNum >= 100 && secretNum <= 500);
        assert.equal(
          announceText.includes(`Correct Number: ${secretNum}`),
          false,
          'Secret number must never be exposed in announcement'
        );

        // 2. Out-of-range guess rejected
        await handleTelegramCommandUpdate({
          updateId: -996002 - suffix,
          message: {
            message_id: 21,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
            from: { id: winnerId, is_bot: false, first_name: 'AliceWinner' },
            text: '/g 999',
          },
          ensureGroupRegistered: ensureGroup,
        });
        assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('Out of Range'));

        // 3. Wrong guess accepted + duplicate blocked
        const wrongNum = secretNum === 250 ? 251 : 250;
        await handleTelegramCommandUpdate({
          updateId: -996003 - suffix,
          message: {
            message_id: 22,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
            from: { id: winnerId, is_bot: false, first_name: 'AliceWinner' },
            text: `/g ${wrongNum}`,
          },
          ensureGroupRegistered: ensureGroup,
        });
        assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('accepted'));

        await handleTelegramCommandUpdate({
          updateId: -996004 - suffix,
          message: {
            message_id: 23,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
            from: { id: winnerId, is_bot: false, first_name: 'AliceWinner' },
            text: `/g ${wrongNum}`,
          },
          ensureGroupRegistered: ensureGroup,
        });
        assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('already guessed'));

        // 4. Correct guess wins atomically and credits real coins & XP
        await handleTelegramCommandUpdate({
          updateId: -996005 - suffix,
          message: {
            message_id: 24,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
            from: { id: winnerId, is_bot: false, first_name: 'AliceWinner', username: 'alicewin' },
            text: `/g ${secretNum}`,
          },
          ensureGroupRegistered: ensureGroup,
        });
        const winText = dryRunCapture.messages.at(-1)?.text || '';
        assert.ok(winText.includes('SECRET NUMBER FOUND!'), `Expected exact winner announcement, got: ${winText}`);
        assert.ok(winText.includes('AliceWinner'));
        assert.ok(winText.includes(String(secretNum)));
        assert.ok(winText.includes('1,456 coins'));
        assert.ok(winText.includes('200'));

        const [winnerProfile] = await db
          .select()
          .from(tgUserProfiles)
          .where(eq(tgUserProfiles.telegramUserId, String(winnerId)))
          .limit(1);
        assert.ok(winnerProfile, 'Winner profile should exist in PostgreSQL');
        assert.ok(winnerProfile.coins >= 1456, `Winner coins should be credited >= 1456, got ${winnerProfile.coins}`);
        assert.ok(winnerProfile.xp >= 200, `Winner XP should be credited >= 200, got ${winnerProfile.xp}`);

        // 5. Second player guessing same winning number after completion gets NO prize
        await handleTelegramCommandUpdate({
          updateId: -996006 - suffix,
          message: {
            message_id: 25,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
            from: { id: runnerUpId, is_bot: false, first_name: 'LatePlayer' },
            text: `/g ${secretNum}`,
          },
          ensureGroupRegistered: ensureGroup,
        });
        assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('No Active Secret Number Event'));

        // 6. Start a second event and cancel it with /cancelled
        await handleTelegramCommandUpdate({
          updateId: -996007 - suffix,
          message: {
            message_id: 26,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
            from: { id: adminId, is_bot: false, first_name: 'EventAdmin' },
            text: '/startevent 500 10 50 30 50',
          },
          ensureGroupRegistered: ensureGroup,
        });
        await handleTelegramCommandUpdate({
          updateId: -996008 - suffix,
          message: {
            message_id: 27,
            date: nowTs,
            chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
            from: { id: adminId, is_bot: false, first_name: 'EventAdmin' },
            text: '/cancelled',
          },
          ensureGroupRegistered: ensureGroup,
        });
        assert.ok((dryRunCapture.messages.at(-1)?.text || '').includes('CANCELLED'));
      }
    );
  } finally {
    await pool.query(`DELETE FROM secret_number_events WHERE telegram_chat_id = $1`, [String(testChatId)]).catch(() => {});
    await db.delete(tgEconomyTransactions).where(eq(tgEconomyTransactions.toTelegramId, String(winnerId))).catch(() => {});
    await db.delete(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, String(winnerId))).catch(() => {});
    await db.delete(groups).where(eq(groups.id, createdGroup.id)).catch(() => {});
  }
});

test('Ultimate Arena, Wrapped, Photo Reports & Studio commands dispatch cleanly with real PNG buffers', async () => {
  const { handleTelegramCommandUpdate } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');
  const { db, createPool } = await import('../src/db/index.ts');
  const { groups, tgUserProfiles } = await import('../src/db/schema.ts');
  const { eq } = await import('drizzle-orm');

  const suffix = Math.floor(Math.random() * 100000);
  const testChatId = -1009966500000 - suffix;
  const userId = 76000000 + suffix;

  const [createdGroup] = await db
    .insert(groups)
    .values({
      telegramChatId: String(testChatId),
      title: `Arena Test Group ${suffix}`,
      isActive: true,
      rankingEnabled: true,
      memberCount: 120,
      allTimeScore: '450',
    })
    .returning();

  const dryRunCapture = {
    messages: [] as Array<{ chatId: number | string; text: string }>,
    simulatedMemberStatus: 'administrator' as const,
  };

  const pool = createPool();
  try {
    await runWithBotContext(
      {
        isClone: false,
        botId: null,
        telegramBotId: null,
        username: 'cchatfightbot',
        firstName: 'KRISH BOT',
        displayName: 'KRISH BOT',
        rawToken: '123456:TEST_TOKEN',
        ownerUid: null,
        ownerTelegramId: String(userId),
        cloneAdminTelegramIds: [],
        welcomeMessage: '',
        broadcastFooter: '',
        allowGroupBroadcast: true,
        allowChannelBroadcast: true,
        maintenanceEnabled: false,
        maintenanceMessage: '',
        enabledModules: DEFAULT_CLONE_MODULES,
        dryRunCapture,
      },
      async () => {
        const nowTs = Math.floor(Date.now() / 1000);
        const ensureGroup = async () => createdGroup;

        // Photo-generating commands
        const photoCmds = ['/rankings', '/wrapped', '/groupinfo', '/today', '/userinfo', '/compare', '/aiinsights'];
        let seq = 1;
        for (const cmd of photoCmds) {
          const out = await handleTelegramCommandUpdate({
            updateId: -995000 - suffix - seq++,
            message: {
              message_id: 50 + seq,
              date: nowTs,
              chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
              from: { id: userId, is_bot: false, first_name: 'ArenaTester', username: `arenatest_${suffix}` },
              text: cmd,
            },
            ensureGroupRegistered: ensureGroup,
          });
          assert.equal(out.handled, true, `Expected ${cmd} to be handled`);
          const reply = dryRunCapture.messages.at(-1)?.text || '';
          assert.ok(reply.includes('[PHOTO_BUFFER]'), `Expected PNG photo output for ${cmd}, got: ${reply}`);
        }

        // Core Arena, Directory, Missions, Studio & Explorer commands
        const arenaCmds = [
          '/toplanguages',
          '/userrank',
          '/directory',
          '/arena',
          '/seasons',
          '/missions',
          '/xpvault',
          '/trophies',
          '/rivals',
          '/streakfreeze',
          '/groupstudio',
          '/milestones',
          '/autogoals',
          '/explore',
          '/explorerprogress',
          '/aipass',
          '/referrals',
          '/spotlight',
          '/pool',
        ];
        for (const cmd of arenaCmds) {
          const before = dryRunCapture.messages.length;
          const out = await handleTelegramCommandUpdate({
            updateId: -995200 - suffix - seq++,
            message: {
              message_id: 100 + seq,
              date: nowTs,
              chat: { id: testChatId, type: 'supergroup', title: createdGroup.title },
              from: { id: userId, is_bot: false, first_name: 'ArenaTester', username: `arenatest_${suffix}` },
              text: cmd,
            },
            ensureGroupRegistered: ensureGroup,
          });
          assert.equal(out.handled, true, `Expected ${cmd} to be handled`);
          assert.equal(dryRunCapture.messages.length > before, true, `Expected reply message for ${cmd}`);
        }
      }
    );
  } finally {
    await pool.query(`DELETE FROM daily_drop_snapshots WHERE group_id = $1`, [createdGroup.id]).catch(() => {});
    await pool.query(`DELETE FROM user_arena_rewards_state WHERE telegram_user_id = $1`, [String(userId)]).catch(() => {});
    await db.delete(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, String(userId))).catch(() => {});
    await db.delete(groups).where(eq(groups.id, createdGroup.id)).catch(() => {});
  }
});

test('Telegram Ads & Promotion System + Advanced Features: full PostgreSQL, Stars, safety, studio PNG, marketplace, booking & RBAC suite', async () => {
  const cryptoMod = await import('crypto');
  const sharp = (await import('sharp')).default;
  const { eq, inArray } = await import('drizzle-orm');
  const { db } = await import('../src/db/index.ts');
  const {
    channels,
    promoAdvertisements,
    promoBookings,
    promoBusinessProfiles,
    promoCampaigns,
    promoChannelProfiles,
    promoClickEvents,
    promoDeliveryLogs,
    promoMarketplaceListings,
    promoNotificationPrefs,
    promoPackages,
    promoReportsAppeals,
    promoSubscriptions,
    telegramStarsPayments,
  } = await import('../src/db/schema.ts');
  const { ALL_BOT_COMMAND_NAMES, BOT_COMMAND_REGISTRY } = await import('../src/server/bot-registry.ts');
  const { handleTelegramCallbackQuery, handleTelegramCommandUpdate } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');
  const {
    PROMO_CORE_COMMAND_NAMES,
    createPromoStarsInvoice,
    ensurePromoAdsTables,
    executeCampaignDeliveryPass,
  } = await import('../src/server/telegram-ads-system.ts');
  const { PROMO_ADVANCED_COMMAND_NAMES, renderAdStudioCardPng } = await import('../src/server/telegram-ads-advanced.ts');
  const { handleSuccessfulPaymentMessage } = await import('../src/server/telegram-stars.ts');

  await ensurePromoAdsTables();

  // 1. Verify all Promo Core + Advanced commands are registered with zero duplicates
  assert.equal(ALL_BOT_COMMAND_NAMES.size, BOT_COMMAND_REGISTRY.length, 'Registry must have zero duplicates');
  for (const cmd of [...PROMO_CORE_COMMAND_NAMES, ...PROMO_ADVANCED_COMMAND_NAMES]) {
    assert.equal(ALL_BOT_COMMAND_NAMES.has(cmd), true, `Missing /${cmd} in BOT_COMMAND_REGISTRY`);
    assert.equal(parseTelegramCommand(`/${cmd}`)?.command, cmd, `parseTelegramCommand failed for /${cmd}`);
  }

  // 2. Verify real Sharp PNG rendering for Ad Design Studio
  const samplePng = await renderAdStudioCardPng({
    title: 'KRISH Verified Tech Digest',
    bodyText: 'Daily verified Telegram engineering tips and real community highlights.',
    templateStyle: 'luxury',
    category: 'Technology',
    watermarkText: 'KRISH PROMO',
    brandColor: '#D97706',
    websiteLabel: 'https://example.com/digest',
  });
  const pngMeta = await sharp(samplePng).metadata();
  assert.equal(pngMeta.format, 'png');
  assert.equal(pngMeta.width, 1080);
  assert.equal(pngMeta.height, 600);

  const suffix = cryptoMod.randomInt(100000, 999999);
  const adminUid = 78800000 + suffix;
  const advertiserUid = 78900000 + suffix;
  const channelOwnerUid = 79000000 + suffix;
  const strangerUid = 79100000 + suffix;
  const testChannelChatId = `-1009988${suffix}`;
  const testChannelUsername = `krishpromo_${suffix}`;
  const testPkgSlug = `testpkg_${suffix}`;
  const nowTs = Math.floor(Date.now() / 1000);

  const dryRunCapture = {
    messages: [] as Array<{ chatId: number | string; text: string }>,
    simulatedMemberStatus: 'member' as const,
  };

  let createdChannelId: number | null = null;
  const createdAdIds: number[] = [];
  const createdCampaignIds: number[] = [];
  const createdBookingIds: number[] = [];
  const createdListingIds: number[] = [];
  const createdReportIds: number[] = [];
  const createdPaymentPayloads: string[] = [];

  try {
    // Seed a real opt-in authorized channel owned by channelOwnerUid
    const [ch] = await db
      .insert(channels)
      .values({
        telegramChatId: testChannelChatId,
        title: `Verified Tech Channel ${suffix}`,
        username: testChannelUsername,
        memberCount: 4200,
        botStatus: 'administrator',
        isActive: true,
        isAuthorized: true,
        canPostMessages: true,
      })
      .returning();
    createdChannelId = ch.id;

    await db.insert(promoChannelProfiles).values({
      channelId: ch.id,
      telegramChatId: testChannelChatId,
      ownerTelegramId: String(channelOwnerUid),
      category: 'Technology',
      adSlotsAvailable: 5,
      slotPriceStars: 150,
      slotPriceLabel: '150 Stars',
      acceptsPromos: true,
      isVerifiedForAds: true,
      verifiedBy: String(adminUid),
      verifiedAt: new Date(),
    });

    await runWithBotContext(
      {
        isClone: false,
        botId: null,
        telegramBotId: null,
        username: 'cchatfightbot',
        firstName: 'KRISH BOT',
        displayName: 'KRISH BOT',
        rawToken: '123456:TEST_TOKEN',
        ownerUid: null,
        ownerTelegramId: String(adminUid),
        cloneAdminTelegramIds: [],
        welcomeMessage: '',
        broadcastFooter: '',
        allowGroupBroadcast: true,
        allowChannelBroadcast: true,
        maintenanceEnabled: false,
        maintenanceMessage: '',
        enabledModules: DEFAULT_CLONE_MODULES,
        dryRunCapture,
      },
      async () => {
        let updSeq = -9910000 - suffix;
        const sendCmd = async (
          fromId: number,
          firstName: string,
          text: string,
          opts?: { chatId?: number; chatType?: 'private' | 'supergroup'; replyToFrom?: { id: number; first_name: string } }
        ) => {
          const out = await handleTelegramCommandUpdate({
            updateId: updSeq--,
            message: {
              message_id: Math.abs(updSeq),
              date: nowTs,
              chat: {
                id: opts?.chatId ?? fromId,
                type: opts?.chatType ?? 'private',
                title: opts?.chatType === 'supergroup' ? 'Test Promo Group' : undefined,
              },
              from: { id: fromId, is_bot: false, first_name: firstName, username: `u_${fromId}` },
              text,
              reply_to_message: opts?.replyToFrom
                ? {
                    message_id: Math.abs(updSeq) - 1,
                    from: { ...opts.replyToFrom, is_bot: false },
                  }
                : undefined,
            },
            ensureGroupRegistered: async () => null,
          });
          assert.equal(out.handled, true, `Expected handled=true for ${text}`);
          return { out, reply: dryRunCapture.messages.at(-1)?.text || '' };
        };

        // 3. Exact Promotional Message Design & Packages
        const promoRes = await sendCmd(advertiserUid, 'AdvUser', '/promotion');
        assert.ok(promoRes.reply.includes('TELEGRAM PROMOTION'));
        assert.ok(promoRes.reply.includes('ADVERTISEMENT CENTER'));
        assert.ok(promoRes.reply.includes('1K+ Audience'));
        assert.ok(promoRes.reply.includes('5K+ Audience'));
        assert.ok(promoRes.reply.includes('10K+ Audience'));
        assert.ok(promoRes.reply.includes('20K+ Audience'));
        assert.ok(promoRes.reply.includes('50K+ Audience'));

        const pkgRes = await sendCmd(advertiserUid, 'AdvUser', '/packages');
        assert.ok(pkgRes.reply.includes('1K+ Audience'));
        assert.ok(pkgRes.reply.includes('50K+ Audience'));

        const helpRes = await sendCmd(advertiserUid, 'AdvUser', '/promotionhelp');
        assert.ok(helpRes.reply.includes('/createad'));

        // 4. Safety Screening rejects misleading/scam ad copy automatically
        const scamRes = await sendCmd(
          advertiserUid,
          'AdvUser',
          '/createad Fast Cash | Guaranteed profit double your money overnight with free money! | https://example.com'
        );
        assert.ok(
          scamRes.reply.toLowerCase().includes('rejected') || scamRes.reply.toLowerCase().includes('policy'),
          `Expected scam ad rejection, got: ${scamRes.reply}`
        );

        // 5. Genuine Ad Creation, Edit, Preview, Studio PNG, Pause/Resume
        const createAdRes = await sendCmd(
          advertiserUid,
          'AdvUser',
          '/createad Krish Dev Digest | Real engineering insights for Telegram community builders. | https://example.com/dev | https://t.me/cchatfightbot | Technology'
        );
        const adIdMatch = createAdRes.reply.match(/#(\d+)/);
        assert.ok(adIdMatch, `Expected created ad ID in reply, got: ${createAdRes.reply}`);
        const adId = Number(adIdMatch[1]);
        createdAdIds.push(adId);

        const editAdRes = await sendCmd(advertiserUid, 'AdvUser', `/editad ${adId} | template | luxury`);
        assert.ok(editAdRes.reply.toLowerCase().includes('updated') || editAdRes.reply.includes('luxury'));

        const previewRes = await sendCmd(advertiserUid, 'AdvUser', `/adpreview ${adId}`);
        assert.ok(previewRes.reply.includes('Krish Dev Digest'));

        const brandRes = await sendCmd(
          advertiserUid,
          'AdvUser',
          '/adbranding Krish Media | KRISH VERIFIED | #D97706 | https://example.com'
        );
        assert.ok(brandRes.reply.includes('AD BRANDING SAVED'));

        const imgRes = await sendCmd(advertiserUid, 'AdvUser', `/adimage ${adId} luxury`);
        assert.ok(imgRes.reply.includes('[PHOTO_BUFFER]'), `Expected real PNG photo buffer, got: ${imgRes.reply}`);

        const myAdsRes = await sendCmd(advertiserUid, 'AdvUser', '/myads');
        assert.ok(myAdsRes.reply.includes(`#${adId}`));

        // 6. RBAC Enforcement: regular user MUST be denied admin commands
        for (const adminOnlyCmd of [
          '/adsadmin',
          `/approvead ${adId}`,
          '/revenue',
          '/exportads',
          `/addpackage ${testPkgSlug} | Test | Test | 1000 | 10 | 3 | 2 | Desc`,
          '/adreview',
          `/blockadvertiser ${strangerUid} spam`,
        ]) {
          const denied = await sendCmd(advertiserUid, 'AdvUser', adminOnlyCmd);
          assert.ok(
            denied.reply.toLowerCase().includes('admin') ||
              denied.reply.toLowerCase().includes('denied') ||
              denied.reply.toLowerCase().includes('authorized'),
            `Expected authorization denial for ${adminOnlyCmd}, got: ${denied.reply}`
          );
        }

        // 7. Campaign Creation + Duplicate Prevention + Admin Approval + Authorized Delivery
        const campRes = await sendCmd(
          advertiserUid,
          'AdvUser',
          `/promote 1k | ${adId} | selected | ${testChannelChatId} | 60 | UTC`
        );
        const campIdMatch = campRes.reply.match(/#(\d+)/);
        assert.ok(campIdMatch, `Expected campaign ID in reply, got: ${campRes.reply}`);
        const campId = Number(campIdMatch[1]);
        createdCampaignIds.push(campId);

        // Duplicate campaign creation within dedupe window must be rejected
        const dupCampRes = await sendCmd(
          advertiserUid,
          'AdvUser',
          `/promote 1k | ${adId} | selected | ${testChannelChatId} | 60 | UTC`
        );
        assert.ok(
          dupCampRes.reply.toLowerCase().includes('duplicate') || dupCampRes.reply.toLowerCase().includes('already'),
          `Expected duplicate campaign rejection, got: ${dupCampRes.reply}`
        );

        // Admin views /pendingads & approves ad (which activates linked pending campaign)
        const pendRes = await sendCmd(adminUid, 'BotOwner', '/pendingads');
        assert.ok(pendRes.reply.includes(`#${adId}`));

        const approveRes = await sendCmd(adminUid, 'BotOwner', `/approvead ${adId}`);
        assert.ok(approveRes.reply.includes('APPROVED'));

        // Execute real opt-in delivery pass -> sends to authorized test channel + logs verified reach
        const pass1 = await executeCampaignDeliveryPass(campId);
        assert.equal(pass1.ok, true);
        assert.equal(pass1.sent, 1, `Expected 1 verified delivery, got ${JSON.stringify(pass1)}`);
        assert.equal(pass1.reachAdded, 4200);

        // Second immediate pass within same window MUST skip duplicate via SHA-256 contentHash
        const pass2 = await executeCampaignDeliveryPass(campId);
        assert.equal(pass2.ok, true);
        assert.equal(pass2.sent, 0);
        assert.equal(pass2.skipped, 1);

        // Pause & Resume ad + linked campaigns
        const pauseRes = await sendCmd(advertiserUid, 'AdvUser', `/pausead ${adId}`);
        assert.ok(pauseRes.reply.toLowerCase().includes('paused'));
        const resumeRes = await sendCmd(advertiserUid, 'AdvUser', `/resumead ${adId}`);
        assert.ok(resumeRes.reply.toLowerCase().includes('resumed') || resumeRes.reply.toLowerCase().includes('active'));

        // Tracking & Reporting commands
        for (const repCmd of [
          `/campaigninfo ${campId}`,
          `/trackcampaign ${campId}`,
          `/campaignreport ${campId}`,
          `/deliveryreport ${campId}`,
          `/clickstats ${campId}`,
          `/conversionstats ${campId}`,
          `/adstats ${adId}`,
          '/mycampaigns',
          '/promotionhistory',
        ]) {
          const r = await sendCmd(advertiserUid, 'AdvUser', repCmd);
          assert.ok(r.reply.length > 20, `Expected non-empty report for ${repCmd}`);
        }

        // 8. Telegram Stars Payment Integrity: Pending -> Confirmed -> Replay Idempotency
        const invoice = await createPromoStarsInvoice({
          chatId: advertiserUid,
          telegramUserId: String(advertiserUid),
          username: `u_${advertiserUid}`,
          payloadPrefix: 'krish_ads_sub_monthly',
          title: 'Monthly Promotion Plan',
          description: 'Verified 30-day promotion subscription',
          starsAmount: 299,
        });
        assert.equal(invoice.ok, true);
        assert.ok(invoice.payload);
        createdPaymentPayloads.push(invoice.payload);

        // Unconfirmed payment MUST NOT activate subscription yet
        const [subBefore] = await db
          .select()
          .from(promoSubscriptions)
          .where(eq(promoSubscriptions.telegramUserId, String(advertiserUid)))
          .limit(1);
        assert.equal(subBefore?.planTier ?? 'free', 'free', 'Unconfirmed payment must never grant paid plan');

        // Confirm real Telegram successful_payment update
        const payOutcome = await handleSuccessfulPaymentMessage({
          chatId: advertiserUid,
          from: { id: advertiserUid, first_name: 'AdvUser', username: `u_${advertiserUid}` },
          payment: {
            currency: 'XTR',
            total_amount: 299,
            invoice_payload: invoice.payload,
            telegram_payment_charge_id: `tg_charge_test_${suffix}`,
            provider_payment_charge_id: `prov_test_${suffix}`,
          },
        });
        assert.equal(payOutcome.handled, true);

        const [subAfter] = await db
          .select()
          .from(promoSubscriptions)
          .where(eq(promoSubscriptions.telegramUserId, String(advertiserUid)))
          .limit(1);
        assert.equal(subAfter?.planTier, 'monthly');
        assert.equal(subAfter?.status, 'active');
        assert.equal(subAfter?.starsPaid, 299);

        // Replay same confirmed charge -> MUST NOT double-count starsPaid
        await handleSuccessfulPaymentMessage({
          chatId: advertiserUid,
          from: { id: advertiserUid, first_name: 'AdvUser', username: `u_${advertiserUid}` },
          payment: {
            currency: 'XTR',
            total_amount: 299,
            invoice_payload: invoice.payload,
            telegram_payment_charge_id: `tg_charge_test_${suffix}`,
            provider_payment_charge_id: `prov_test_${suffix}`,
          },
        });
        const [subReplay] = await db
          .select()
          .from(promoSubscriptions)
          .where(eq(promoSubscriptions.telegramUserId, String(advertiserUid)))
          .limit(1);
        assert.equal(subReplay?.starsPaid, 299, 'Replayed Telegram payment must not double-credit starsPaid');

        const revRes = await sendCmd(adminUid, 'BotOwner', '/revenue');
        assert.ok(revRes.reply.includes('REVENUE'));

        // 9. Admin Package CRUD & Analytics
        const addPkg = await sendCmd(
          adminUid,
          'BotOwner',
          `/addpackage ${testPkgSlug} | Custom Test Pack | 2K+ Audience | 2000 | 99 | 5 | 4 | Automated test package`
        );
        assert.ok(addPkg.reply.includes('ADDED') || addPkg.reply.includes(testPkgSlug));
        await sendCmd(adminUid, 'BotOwner', `/editpackage ${testPkgSlug} | price | 120`);
        await sendCmd(adminUid, 'BotOwner', `/removepackage ${testPkgSlug}`);
        await sendCmd(adminUid, 'BotOwner', '/adanalytics');
        await sendCmd(adminUid, 'BotOwner', '/allcampaigns');
        await sendCmd(adminUid, 'BotOwner', '/activeadvertisers');
        await sendCmd(adminUid, 'BotOwner', '/topcampaigns');
        await sendCmd(adminUid, 'BotOwner', '/failedcampaigns');
        await sendCmd(adminUid, 'BotOwner', '/exportads');

        // 10. Smart Ad Marketplace + Promotion Booking + Owner Approval Callback
        await sendCmd(advertiserUid, 'AdvUser', '/admarket');
        await sendCmd(advertiserUid, 'AdvUser', '/adcategories');
        const postAdRes = await sendCmd(
          advertiserUid,
          'AdvUser',
          `/postad Tech Launch Request | Technology | 200 | Seeking verified tech channels | ${adId}`
        );
        const listId1 = postAdRes.reply.match(/#(\d+)/);
        if (listId1) createdListingIds.push(Number(listId1[1]));

        const sellAdRes = await sendCmd(
          channelOwnerUid,
          'ChanOwner',
          `/sellad @${testChannelUsername} | Technology | 150 | Prime pinned slot`
        );
        const listId2 = sellAdRes.reply.match(/#(\d+)/);
        assert.ok(listId2, `Expected sellad listing ID, got: ${sellAdRes.reply}`);
        createdListingIds.push(Number(listId2[1]));

        await sendCmd(advertiserUid, 'AdvUser', '/browseads Technology');
        await sendCmd(advertiserUid, 'AdvUser', '/adrequests');

        const bookRes = await sendCmd(
          advertiserUid,
          'AdvUser',
          `/bookpromo @${testChannelUsername} | 2027-06-15 | 18:00 | ${adId} | Launch day placement`
        );
        const bookIdMatch = bookRes.reply.match(/#(\d+)/);
        assert.ok(bookIdMatch, `Expected booking ID in reply, got: ${bookRes.reply}`);
        const bookingId = Number(bookIdMatch[1]);
        createdBookingIds.push(bookingId);

        // Non-owner stranger MUST be denied booking approval callback
        const strangerApprove = await handleTelegramCallbackQuery(updSeq--, {
          id: `cb_stranger_book_${suffix}`,
          from: { id: strangerUid, is_bot: false, first_name: 'Stranger' },
          message: { message_id: 9991, chat: { id: strangerUid, type: 'private' } },
          data: `ads:book:approve:${bookingId}`,
        });
        assert.equal(strangerApprove.handled, true);
        assert.equal(strangerApprove.reason, 'ads_book_owner_only');

        // Actual channel owner approves booking cleanly
        const ownerApprove = await handleTelegramCallbackQuery(updSeq--, {
          id: `cb_owner_book_${suffix}`,
          from: { id: channelOwnerUid, is_bot: false, first_name: 'ChanOwner' },
          message: { message_id: 9992, chat: { id: channelOwnerUid, type: 'private' } },
          data: `ads:book:approve:${bookingId}`,
        });
        assert.equal(ownerApprove.handled, true);
        assert.equal(ownerApprove.reason, 'ads_book_approved');

        const statusRes = await sendCmd(advertiserUid, 'AdvUser', `/bookingstatus ${bookingId}`);
        assert.ok(statusRes.reply.toLowerCase().includes('approved'));

        await sendCmd(advertiserUid, 'AdvUser', '/mybookings');
        await sendCmd(advertiserUid, 'AdvUser', '/bookingcalendar');

        // 11. Safety Report + Appeal + Admin Review, Business Dashboard, Referrals & Notifications
        await sendCmd(advertiserUid, 'AdvUser', '/adpolicy');
        const repRes = await sendCmd(strangerUid, 'Stranger', `/reportad ${adId} Test moderation review`);
        const repMatch = repRes.reply.match(/#(\d+)/);
        if (repMatch) createdReportIds.push(Number(repMatch[1]));

        const appealRes = await sendCmd(advertiserUid, 'AdvUser', `/appealad ${adId} | Verified genuine tech newsletter`);
        const appMatch = appealRes.reply.match(/#(\d+)/);
        if (appMatch) createdReportIds.push(Number(appMatch[1]));

        await sendCmd(adminUid, 'BotOwner', '/adreview');
        await sendCmd(advertiserUid, 'AdvUser', '/myreferrals');
        await sendCmd(advertiserUid, 'AdvUser', '/referralleaderboard');
        await sendCmd(advertiserUid, 'AdvUser', '/business');
        await sendCmd(advertiserUid, 'AdvUser', '/businessprofile');
        await sendCmd(advertiserUid, 'AdvUser', '/businessstats');
        await sendCmd(advertiserUid, 'AdvUser', '/businessbilling');
        await sendCmd(advertiserUid, 'AdvUser', '/businesshistory');
        await sendCmd(advertiserUid, 'AdvUser', '/adnotifications toggle failureAlerts');

        // 12. Verify group /promote replying to a member STILL routes to group-management (non-breaking!)
        const grpPromote = await sendCmd(advertiserUid, 'AdvUser', '/promote', {
          chatId: -10099112233,
          chatType: 'supergroup',
          replyToFrom: { id: strangerUid, first_name: 'MemberTarget' },
        });
        assert.equal(
          grpPromote.reply.includes('ADVERTISEMENT CENTER'),
          false,
          'Group reply /promote must stay routed to group admin management, not promo system'
        );
      }
    );
  } finally {
    if (createdReportIds.length > 0) {
      await db.delete(promoReportsAppeals).where(inArray(promoReportsAppeals.id, createdReportIds)).catch(() => {});
    }
    if (createdBookingIds.length > 0) {
      await db.delete(promoBookings).where(inArray(promoBookings.id, createdBookingIds)).catch(() => {});
    }
    if (createdListingIds.length > 0) {
      await db.delete(promoMarketplaceListings).where(inArray(promoMarketplaceListings.id, createdListingIds)).catch(() => {});
    }
    if (createdCampaignIds.length > 0) {
      await db.delete(promoDeliveryLogs).where(inArray(promoDeliveryLogs.campaignId, createdCampaignIds)).catch(() => {});
      await db.delete(promoClickEvents).where(inArray(promoClickEvents.campaignId, createdCampaignIds)).catch(() => {});
      await db.delete(promoCampaigns).where(inArray(promoCampaigns.id, createdCampaignIds)).catch(() => {});
    }
    if (createdAdIds.length > 0) {
      await db.delete(promoAdvertisements).where(inArray(promoAdvertisements.id, createdAdIds)).catch(() => {});
    }
    if (createdPaymentPayloads.length > 0) {
      await db
        .delete(telegramStarsPayments)
        .where(inArray(telegramStarsPayments.invoicePayload, createdPaymentPayloads))
        .catch(() => {});
    }
    await db
      .delete(promoSubscriptions)
      .where(eq(promoSubscriptions.telegramUserId, String(advertiserUid)))
      .catch(() => {});
    await db
      .delete(promoBusinessProfiles)
      .where(eq(promoBusinessProfiles.telegramUserId, String(advertiserUid)))
      .catch(() => {});
    await db
      .delete(promoNotificationPrefs)
      .where(eq(promoNotificationPrefs.telegramUserId, String(advertiserUid)))
      .catch(() => {});
    await db.delete(promoPackages).where(eq(promoPackages.slug, testPkgSlug)).catch(() => {});
    if (createdChannelId !== null) {
      await db.delete(promoChannelProfiles).where(eq(promoChannelProfiles.channelId, createdChannelId)).catch(() => {});
      await db.delete(channels).where(eq(channels.id, createdChannelId)).catch(() => {});
    }
  }
});

test('Anime Mega Redesign: 11 UI components, 12 PNG card templates, 12 Home callbacks, 27 new commands, privacy-safe search, /dailyreward & RBAC', async () => {
  const cryptoMod = await import('crypto');
  const sharp = (await import('sharp')).default;
  const { eq, inArray } = await import('drizzle-orm');
  const { db } = await import('../src/db/index.ts');
  const {
    dailyRewardClaims,
    groups,
    tgEconomyTransactions,
    tgUserProfiles,
    userPreferences,
  } = await import('../src/db/schema.ts');
  const { ALL_BOT_COMMAND_NAMES, BOT_COMMAND_REGISTRY } = await import('../src/server/bot-registry.ts');
  const {
    AnimeDivider,
    AnimeErrorMessage,
    AnimeFooter,
    AnimeHeader,
    AnimeHelpMenu,
    AnimeInfoCard,
    AnimeInlineKeyboard,
    AnimeProfileCard,
    AnimeRankingCard,
    AnimeSuccessMessage,
    AnimeWarningMessage,
  } = await import('../src/server/bot-reply-formatter.ts');
  const {
    renderAchievementCardPng,
    renderAiInsightsCardPng,
    renderGameResultCardPng,
    renderGroupInfoCardPng,
    renderGroupRankingCardPng,
    renderMonthlyRankingCardPng,
    renderPromotionReportCardPng,
    renderRankingsCardPng,
    renderTodayReportPng,
    renderUserProfileCardPng,
    renderWeeklyRankingCardPng,
    renderWrappedStoryPng,
  } = await import('../src/server/visual-report-cards.ts');
  const {
    ANIME_MEGA_COMMAND_NAMES,
    analyzePublicPhoneMetadata,
    decodePublicVehicleRto,
  } = await import('../src/server/anime-mega-upgrade.ts');
  const { ANIME_HELP_CATEGORIES } = await import('../src/server/kawaii-command-directory.ts');
  const { handleTelegramCallbackQuery, handleTelegramCommandUpdate } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');

  // 1. Verify all 11 centralized Kawaii Anime Luxury UI components
  assert.ok(AnimeHeader('KRISH WORLD', 'Starlight Edition').includes('KRISH WORLD'));
  assert.ok(AnimeFooter('Powered by KRISH').includes('KRISH GROUP RANKING PRO'));
  assert.ok(AnimeDivider('DETAILS').includes('DETAILS'));
  assert.ok(
    AnimeProfileCard({
      name: 'Sakura',
      userId: '12345',
      rank: '#1',
      level: 5,
      xp: 900,
    }).includes('Sakura')
  );
  assert.ok(
    AnimeRankingCard({
      title: 'Top Groups',
      periodLabel: 'DAILY',
      entries: [{ rank: 1, name: 'Sakura Guild', metric: '500 msgs' }],
    }).includes('Sakura Guild')
  );
  assert.ok(AnimeInfoCard({ title: 'Info', lines: ['Line 1'] }).includes('Line 1'));
  assert.ok(AnimeSuccessMessage({ title: 'Done', action: 'SAVED', details: ['Saved cleanly'] }).includes('SUCCESS'));
  assert.ok(AnimeErrorMessage({ reason: 'Invalid input' }).includes('ERROR'));
  assert.ok(AnimeWarningMessage({ title: 'Notice', message: 'Check args' }).includes('NOTICE'));
  assert.ok(
    AnimeHelpMenu({
      title: 'Help',
      totalCommands: ALL_BOT_COMMAND_NAMES.size,
      items: [{ label: '/start', description: 'Open menu' }],
    }).includes('/start')
  );
  const kb = AnimeInlineKeyboard([[{ text: 'Rankings', callback_data: 'home:rankings' }]], {
    backCallback: 'ahelp:home',
    homeCallback: 'home:main',
    closeCallback: 'kui:close',
  });
  assert.equal(kb.inline_keyboard.length, 2);

  // 2. Verify all 9 Anime Help Categories & zero duplicate commands across the full registry
  assert.equal(ANIME_HELP_CATEGORIES.length, 9);
  assert.equal(ALL_BOT_COMMAND_NAMES.size, BOT_COMMAND_REGISTRY.length, 'Zero duplicate commands allowed');
  assert.equal(ANIME_MEGA_COMMAND_NAMES.size, 27);
  for (const cmd of ANIME_MEGA_COMMAND_NAMES) {
    assert.equal(ALL_BOT_COMMAND_NAMES.has(cmd), true, `Missing /${cmd} in BOT_COMMAND_REGISTRY`);
  }

  // 3. Verify all 12 Anime Luxury PNG card templates render real PNG buffers with exact dimensions
  const templateChecks: Array<{ name: string; w: number; h: number; render: () => Promise<Buffer> }> = [
    {
      name: '1_global_ranking',
      w: 1200,
      h: 760,
      render: () =>
        renderRankingsCardPng({
          title: 'GLOBAL RANKING',
          subtitle: 'Top Communities',
          badgeText: 'GLOBAL',
          rows: [{ rank: 1, name: 'Sakura Squad', metricValue: '2,400 pts' }],
        }),
    },
    {
      name: '2_group_ranking',
      w: 1200,
      h: 760,
      render: () =>
        renderGroupRankingCardPng({
          groupTitle: 'Sakura Squad',
          globalRank: '#1',
          score: 2400,
          messagesCount: 5100,
          activeMembers: 84,
          topMembers: [{ rank: 1, name: 'Aoi', metricValue: '420 msgs' }],
        }),
    },
    {
      name: '3_user_profile',
      w: 1200,
      h: 720,
      render: () =>
        renderUserProfileCardPng({
          displayName: 'Aoi Chan',
          username: 'aoichan',
          telegramUserId: '998877',
          rankLabel: '#2',
          level: 14,
          xp: 6400,
          coins: 2100,
          messages: 840,
          streak: 11,
          statusLabel: 'ANIME VIP',
        }),
    },
    {
      name: '4_daily_ranking',
      w: 1200,
      h: 760,
      render: () =>
        renderTodayReportPng({
          dateLabel: '2026-12-13',
          scopeTitle: 'Sakura Squad',
          totalMessagesToday: 380,
          activeMembersToday: 42,
          deltaLabel: '+22%',
          topLeaders: [{ rank: 1, name: 'Aoi', count: 95 }],
        }),
    },
    {
      name: '5_weekly_ranking',
      w: 1200,
      h: 760,
      render: () =>
        renderWeeklyRankingCardPng({
          weekLabel: '2026-W50',
          scopeTitle: 'Global Network',
          totalMessages: 8420,
          rows: [{ rank: 1, name: 'Sakura Squad', metricValue: '3,100 msgs' }],
        }),
    },
    {
      name: '6_monthly_ranking',
      w: 1200,
      h: 760,
      render: () =>
        renderMonthlyRankingCardPng({
          monthLabel: '2026-12',
          scopeTitle: 'Global Network',
          totalMessages: 31200,
          rows: [{ rank: 1, name: 'Sakura Squad', metricValue: '12,400 msgs' }],
        }),
    },
    {
      name: '7_wrapped_story',
      w: 1080,
      h: 1920,
      render: () =>
        renderWrappedStoryPng({
          year: 2026,
          groupTitle: 'Sakura Squad',
          rankLabel: '#1',
          totalMessages: 31200,
          activeMembers: 120,
          totalMembers: 450,
          growthLabel: '+34%',
          topContributors: [{ name: 'Aoi', messages: 4200 }],
          monthlyBars: [{ label: '11/26', count: 14000 }, { label: '12/26', count: 17200 }],
          popularGames: ['WORDLE (45)'],
          peakDayLabel: '2026-12-12',
          achievements: ['Global #1'],
          dataNote: 'Verified PostgreSQL snapshot.',
        }),
    },
    {
      name: '8_achievement',
      w: 1200,
      h: 720,
      render: () =>
        renderAchievementCardPng({
          memberName: 'Aoi Chan',
          level: 14,
          totalUnlocked: 3,
          badges: [{ title: 'Starlight Champion', subtitle: 'Top 1% Global XP', tier: 'gold' }],
        }),
    },
    {
      name: '9_group_stats',
      w: 1200,
      h: 720,
      render: () =>
        renderGroupInfoCardPng({
          groupTitle: 'Sakura Squad',
          username: 'sakurasquad',
          chatId: '-100123456',
          rankLabel: '#1',
          score: 9200,
          memberCount: 450,
          totalMessages: 31200,
          activeToday: 120,
          category: 'Anime',
          language: 'EN',
          healthLabel: 'THRIVING',
        }),
    },
    {
      name: '10_ai_insights',
      w: 1200,
      h: 760,
      render: () =>
        renderAiInsightsCardPng({
          groupTitle: 'Sakura Squad',
          modelLabel: 'gemini-4-hydrogen',
          totalMessages: 31200,
          activeMembers: 120,
          rankLabel: '#1',
          headline: 'Peak Weekend Engagement Detected',
          bullets: ['Evening quizzes boosted participation by 24%.'],
        }),
    },
    {
      name: '11_promotion_report',
      w: 1200,
      h: 720,
      render: () =>
        renderPromotionReportCardPng({
          campaignTitle: 'Anime Fest Promo',
          statusLabel: 'ACTIVE',
          packageName: '5K+ Audience',
          deliveredCount: 3400,
          failedCount: 12,
          targetAudience: 5000,
          approvalStatus: 'Admin Approved',
          dateRangeLabel: '2026-12-01 to 2026-12-31',
        }),
    },
    {
      name: '12_game_result',
      w: 1200,
      h: 720,
      render: () =>
        renderGameResultCardPng({
          gameName: 'AI Quiz Arena',
          outcomeLabel: 'VICTORY',
          playerName: 'Aoi Chan',
          scoreLabel: '10 / 10',
          coinsDelta: 250,
          xpEarned: 150,
          summaryLine: 'Perfect streak in Anime Trivia!',
        }),
    },
  ];
  for (const tpl of templateChecks) {
    const buf = await tpl.render();
    assert.ok(buf.length > 5000, `Template ${tpl.name} PNG buffer too small`);
    const meta = await sharp(buf).metadata();
    assert.equal(meta.format, 'png', `Template ${tpl.name} must be PNG`);
    assert.equal(meta.width, tpl.w, `Template ${tpl.name} width mismatch`);
    assert.equal(meta.height, tpl.h, `Template ${tpl.name} height mismatch`);
  }

  // 4. Verify privacy-safe /vehicleinfo & /numinfo decoders never expose personal PII
  const rto = decodePublicVehicleRto('MH-01-AB-1234');
  assert.equal(rto.valid, true);
  assert.equal(rto.stateName, 'Maharashtra');
  assert.ok(rto.rtoOffice?.includes('Mumbai South'));

  const numMeta = analyzePublicPhoneMetadata('+919876543210');
  assert.equal(numMeta.validFormat, true);
  assert.equal(numMeta.country, 'India');
  assert.equal(numMeta.callingCode, '+91');
  assert.ok(numMeta.e164Masked.includes('*'), 'Phone number must be masked for privacy');

  // 5. End-to-end live DB & Bot Router tests for Home callbacks, new commands, /dailyreward & RBAC
  const suffix = cryptoMod.randomInt(100000, 999999);
  const ownerUid = 88100000 + suffix;
  const memberUid = 88200000 + suffix;
  const testChatId = -1009944000000 - suffix;
  const nowTs = Math.floor(Date.now() / 1000);

  const [testGroup] = await db
    .insert(groups)
    .values({
      telegramChatId: String(testChatId),
      title: `Anime Test Guild ${suffix}`,
      username: `animeguild_${suffix}`,
      isActive: true,
      rankingEnabled: true,
      memberCount: 150,
      allTimeScore: '620',
      totalVerifiedEvents: 120,
    })
    .returning();

  const dryRunCapture = {
    messages: [] as Array<{ chatId: number | string; text: string }>,
    simulatedMemberStatus: 'member' as const,
  };

  try {
    await runWithBotContext(
      {
        isClone: false,
        botId: null,
        telegramBotId: null,
        username: 'cchatfightbot',
        firstName: 'KRISH BOT',
        displayName: 'KRISH BOT',
        rawToken: '123456:TEST_TOKEN',
        ownerUid: null,
        ownerTelegramId: String(ownerUid),
        cloneAdminTelegramIds: [],
        welcomeMessage: '',
        broadcastFooter: '',
        allowGroupBroadcast: true,
        allowChannelBroadcast: true,
        maintenanceEnabled: false,
        maintenanceMessage: '',
        enabledModules: DEFAULT_CLONE_MODULES,
        dryRunCapture,
      },
      async () => {
        let seq = 1;
        const runCmd = async (uid: number, text: string, inGroup = true) => {
          const out = await handleTelegramCommandUpdate({
            updateId: -985000 - suffix - seq++,
            message: {
              message_id: 200 + seq,
              date: nowTs,
              chat: inGroup
                ? { id: testChatId, type: 'supergroup', title: testGroup.title }
                : { id: uid, type: 'private' },
              from: { id: uid, is_bot: false, first_name: uid === ownerUid ? 'BotOwner' : 'SakuraUser', username: `u_${uid}` },
              text,
            },
            ensureGroupRegistered: async () => testGroup,
          });
          assert.equal(out.handled, true, `Command "${text}" should be handled`);
          return { out, reply: dryRunCapture.messages.at(-1)?.text || '' };
        };

        // 5a. /start renders Anime World Welcome Banner
        const startRes = await runCmd(memberUid, '/start', false);
        assert.ok(startRes.reply.includes('WELCOME TO KRISH WORLD'));
        assert.ok(startRes.reply.includes('SakuraUser'));

        // 5b. All 12 Anime Home Menu callbacks + Back/Home/Pagination work cleanly
        for (const cbData of [
          'home:rankings',
          'home:members',
          'home:games',
          'home:economy',
          'home:ai',
          'home:search',
          'home:promotion',
          'home:analytics',
          'home:achievements',
          'home:settings',
          'home:allcommands',
          'home:help',
          'ahelp:cat:0:1',
          'allcmd:2',
          'home:main',
        ]) {
          const cbOut = await handleTelegramCallbackQuery(-986000 - suffix - seq++, {
            id: `cb_anime_${seq}`,
            from: { id: memberUid, first_name: 'SakuraUser' },
            message: { message_id: 500 + seq, chat: { id: memberUid, type: 'private' } },
            data: cbData,
          });
          assert.equal(cbOut.handled, true, `Expected callback ${cbData} to be handled`);
        }

        // 5c. Execute public commands across Group, Member, Search, AI Help, Gaming, Personal & Help suites
        const publicChecks: Array<[string, string]> = [
          ['/groupinsights', '[PHOTO_BUFFER]'],
          ['/groupmilestones', 'GROUP MILESTONES'],
          ['/memberhistory', 'MEMBER HISTORY'],
          ['/memberrank', '[PHOTO_BUFFER]'],
          ['/memberbadges', '[PHOTO_BUFFER]'],
          ['/memberachievements', '[PHOTO_BUFFER]'],
          [`/username @animeguild_${suffix}`, testGroup.title],
          [`/groupsearch Anime Test Guild ${suffix}`, testGroup.title],
          ['/channelsearch', 'CHANNEL DIRECTORY SEARCH'],
          ['/botsearch vehicleinfo', '/vehicleinfo'],
          ['/vehicleinfo MH-01-AB-1234', 'Maharashtra'],
          ['/numinfo +919876543210', 'India'],
          ['/aihelp', 'KRISH AI CENTER GUIDE'],
          ['/gamehistory', '[PHOTO_BUFFER]'],
          ['/myactivity', 'MY ACTIVITY SUMMARY'],
          ['/mybadges', '[PHOTO_BUFFER]'],
          ['/mysettings', 'PERSONAL SETTINGS'],
          ['/allcommands 1', 'All Registered Commands'],
          ['/category ranking', 'Ranking'],
          ['/searchcommand dailyreward', '/dailyreward'],
        ];
        for (const [cmdStr, expectedFragment] of publicChecks) {
          const res = await runCmd(memberUid, cmdStr, true);
          assert.ok(
            res.reply.includes(expectedFragment),
            `Expected "${expectedFragment}" for ${cmdStr}, got: ${res.reply.slice(0, 220)}`
          );
        }

        // 5d. /dailyreward atomic claim + duplicate-claim guard
        const claim1 = await runCmd(memberUid, '/dailyreward', false);
        assert.equal(claim1.out.reason, 'dailyreward_claimed');
        assert.ok(claim1.reply.includes('DAILY REWARD CLAIMED'));
        assert.ok(claim1.reply.includes('Previous Balance:'));
        assert.ok(claim1.reply.includes('New Balance:'));

        const claim2 = await runCmd(memberUid, '/dailyreward', false);
        assert.equal(claim2.out.reason, 'dailyreward_already_claimed');
        assert.ok(claim2.reply.includes('Already Claimed Today'));

        // 5e. /mysettings live toggle callback persists to PostgreSQL
        const toggleOut = await handleTelegramCallbackQuery(-987000 - suffix, {
          id: `cb_myset_${suffix}`,
          from: { id: memberUid, first_name: 'SakuraUser' },
          message: { message_id: 901, chat: { id: memberUid, type: 'private' } },
          data: 'myset:notif',
        });
        assert.equal(toggleOut.handled, true);
        assert.equal(toggleOut.reason, 'myset_updated');

        // 5f. Strict RBAC on /adminpanel, /commandstats, /featurestatus + adm:* callbacks
        for (const adminCmd of ['/adminpanel', '/commandstats', '/featurestatus']) {
          const denied = await runCmd(memberUid, adminCmd, false);
          assert.ok(denied.out.reason.endsWith('_denied'), `Regular member must be denied on ${adminCmd}`);
          assert.ok(denied.reply.includes('ACCESS DENIED'));

          const allowed = await runCmd(ownerUid, adminCmd, false);
          assert.ok(allowed.out.reason.endsWith('_ok'), `Owner must succeed on ${adminCmd}`);
        }

        const deniedAdmCb = await handleTelegramCallbackQuery(-987100 - suffix, {
          id: `cb_adm_deny_${suffix}`,
          from: { id: memberUid, first_name: 'SakuraUser' },
          message: { message_id: 902, chat: { id: memberUid, type: 'private' } },
          data: 'adm:features',
        });
        assert.equal(deniedAdmCb.reason, 'adm_callback_denied');

        const okAdmCb = await handleTelegramCallbackQuery(-987101 - suffix, {
          id: `cb_adm_ok_${suffix}`,
          from: { id: ownerUid, first_name: 'BotOwner' },
          message: { message_id: 903, chat: { id: ownerUid, type: 'private' } },
          data: 'adm:features',
        });
        assert.equal(okAdmCb.reason, 'adm_features_viewed');
      }
    );
  } finally {
    const { walletLedgerEntries } = await import('../src/db/schema.ts');
    await db.delete(walletLedgerEntries).where(eq(walletLedgerEntries.userId, String(memberUid))).catch(() => {});
    await db.delete(dailyRewardClaims).where(eq(dailyRewardClaims.telegramUserId, String(memberUid))).catch(() => {});
    await db.delete(tgEconomyTransactions).where(eq(tgEconomyTransactions.toTelegramId, String(memberUid))).catch(() => {});
    await db.delete(userPreferences).where(eq(userPreferences.telegramUserId, String(memberUid))).catch(() => {});
    await db.delete(tgUserProfiles).where(inArray(tgUserProfiles.telegramUserId, [String(memberUid), String(ownerUid)])).catch(() => {});
    await db.delete(groups).where(eq(groups.id, testGroup.id)).catch(() => {});
  }
});

test('Critical Game Economy Repair: all 10 production scenarios (earn, spend, give, opt-in rob, anime duel, duplicate guard, DB failure, concurrency, level/XP, historical preservation)', async () => {
  const cryptoMod = await import('crypto');
  const { eq, inArray, notInArray, or, sql } = await import('drizzle-orm');
  const { db } = await import('../src/db/index.ts');
  const {
    animeDuels,
    animeDuelStats,
    dailyRewardClaims,
    robChallengeProfiles,
    tgEconomyTransactions,
    tgUserProfiles,
    walletLedgerEntries,
    walletLedgerErrors,
  } = await import('../src/db/schema.ts');
  const { handleTelegramCallbackQuery, handleTelegramCommandUpdate } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');
  const {
    computeLiveLevelProgress,
    executeAtomicTransfer,
    executeAtomicWalletChange,
  } = await import('../src/server/economy-ledger-engine.ts');

  const suffix = cryptoMod.randomInt(100000, 899999);
  const aliceUid = 991000000 + suffix;
  const bobUid = 992000000 + suffix;
  const ownerUid = 993000000 + suffix;
  const aliceId = String(aliceUid);
  const bobId = String(bobUid);
  const ownerId = String(ownerUid);
  const aliceUser = `alice_econ_${suffix}`;
  const bobUser = `bob_econ_${suffix}`;
  const testUserIds = [aliceId, bobId, ownerId];

  // Snapshot real production records BEFORE testing so we prove 100% zero contamination
  const [prodProfilesBefore] = await db
    .select({
      count: sql<number>`count(*)::int`,
      sumCoins: sql<string>`coalesce(sum(${tgUserProfiles.coins}), 0)::text`,
    })
    .from(tgUserProfiles)
    .where(notInArray(tgUserProfiles.telegramUserId, testUserIds));
  const [prodTxBefore] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(tgEconomyTransactions);

  const dryRunCapture = {
    messages: [] as Array<{ chatId: number | string; text: string }>,
    simulatedMemberStatus: 'member' as const,
  };

  try {
    // Seed Alice with XP=220 (qualifies for Level 3) but intentionally stale level=1 to verify auto-heal!
    await db.insert(tgUserProfiles).values([
      {
        telegramUserId: aliceId,
        username: aliceUser,
        firstName: 'AliceEcon',
        coins: 2000,
        xp: 220,
        level: 1, // intentionally stale — must auto-heal to Level 3!
      },
      {
        telegramUserId: bobId,
        username: bobUser,
        firstName: 'BobEcon',
        coins: 1500,
        xp: 55,
        level: 2,
      },
      {
        telegramUserId: ownerId,
        username: `owner_econ_${suffix}`,
        firstName: 'OwnerEcon',
        coins: 500,
        xp: 0,
        level: 1,
      },
    ]);

    await runWithBotContext(
      {
        isClone: false,
        botId: null,
        telegramBotId: null,
        username: 'cchatfightbot',
        firstName: 'KRISH BOT',
        displayName: 'KRISH BOT',
        rawToken: '123456:TEST_TOKEN',
        ownerUid: null,
        ownerTelegramId: ownerId,
        cloneAdminTelegramIds: [],
        welcomeMessage: '',
        broadcastFooter: '',
        allowGroupBroadcast: true,
        allowChannelBroadcast: true,
        maintenanceEnabled: false,
        maintenanceMessage: '',
        enabledModules: DEFAULT_CLONE_MODULES,
        dryRunCapture,
      },
      async () => {
        let updId = -970000 - suffix;
        const nowTs = Math.floor(Date.now() / 1000);

        const runCmd = async (
          from: { id: number; first_name: string; username?: string },
          text: string,
          chatType: 'private' | 'supergroup' = 'supergroup'
        ) => {
          const out = await handleTelegramCommandUpdate({
            updateId: updId--,
            message: {
              message_id: Math.abs(updId),
              date: nowTs,
              chat:
                chatType === 'private'
                  ? { id: from.id, type: 'private' }
                  : { id: -100991234, type: 'supergroup', title: 'Economy Test Arena' },
              from: { ...from, is_bot: false },
              text,
            },
            ensureGroupRegistered: async () => null,
          });
          return { out, reply: dryRunCapture.messages.at(-1)?.text || '' };
        };

        const aliceFrom = { id: aliceUid, first_name: 'AliceEcon', username: aliceUser };
        const bobFrom = { id: bobUid, first_name: 'BobEcon', username: bobUser };
        const ownerFrom = { id: ownerUid, first_name: 'OwnerEcon', username: `owner_econ_${suffix}` };

        // ------------------------------------------------------------------
        // SCENARIO 1 & 9: Live Balance + Stale Level=1 Auto-Heal + Coin Earning
        // ------------------------------------------------------------------
        const balInit = await runCmd(aliceFrom, '/balance', 'private');
        assert.equal(balInit.out.handled, true);
        assert.ok(balInit.reply.includes('𝐖𝐀𝐋𝐋𝐄𝐓 𝐏𝐑𝐎𝐅𝐈𝐋𝐄'));
        assert.ok(balInit.reply.includes('Current Balance: <b>$2,000</b>'));
        assert.ok(balInit.reply.includes('Level 3'), 'Stored XP=220 must compute Level 3, never stuck at Level 1');

        const lvDm = await runCmd(aliceFrom, '/level', 'private');
        assert.ok(lvDm.reply.includes('Level 3'));
        assert.ok(lvDm.reply.includes('220 XP'));

        const xpDm = await runCmd(aliceFrom, '/xp', 'private');
        assert.ok(xpDm.reply.includes('220 XP'));
        assert.ok(xpDm.reply.includes('Level 3'));

        // Earn via /dailyreward (awards +100 coins, +40 XP -> XP=260, balance=2100)
        const earnRes = await runCmd(aliceFrom, '/dailyreward', 'private');
        assert.equal(earnRes.out.reason, 'dailyreward_claimed');
        assert.ok(earnRes.reply.includes('Previous Balance: <b>$2,000</b>'));
        assert.ok(earnRes.reply.includes('New Balance: <b>$2,100</b>'));

        // Level-up bonus test: push Alice XP from 260 -> 460 (crosses 450 XP -> Level 4, triggers atomic bonus)
        const lvlUpRes = await executeAtomicWalletChange({
          user: aliceFrom,
          coinsDelta: 50,
          xpDelta: 200,
          txType: 'Earn',
          description: 'XP level-up progression test',
          txKey: `test_lvlup:${suffix}`,
          command: 'test_lvlup',
        });
        assert.equal(lvlUpRes.ok, true);
        assert.equal(lvlUpRes.previousLevel, 3);
        assert.equal(lvlUpRes.newLevel, 4);
        assert.equal(lvlUpRes.leveledUp, true);
        assert.ok(lvlUpRes.levelUpBonusCoins > 0, 'Level up must award atomic bonus coins');
        assert.equal(lvlUpRes.newBalance, 2100 + 50 + lvlUpRes.levelUpBonusCoins);
        const aliceBalAfterLvl = lvlUpRes.newBalance;

        // ------------------------------------------------------------------
        // SCENARIO 2: Coin Spending (/buy + /sell) & Non-Negative Guard
        // ------------------------------------------------------------------
        const buyRes = await runCmd(aliceFrom, '/buy lucky_charm'); // costs $300
        assert.equal(buyRes.out.handled, true);
        assert.ok(buyRes.reply.includes('SHOP PURCHASE CONFIRMED'));
        assert.ok(buyRes.reply.includes(`New Balance: <b>$${(aliceBalAfterLvl - 300).toLocaleString()}</b>`));

        const sellRes = await runCmd(aliceFrom, '/sell lucky_charm'); // refunds $180
        assert.equal(sellRes.out.handled, true);
        assert.ok(sellRes.reply.includes('ITEM SOLD'));
        assert.ok(sellRes.reply.includes(`New Balance: <b>$${(aliceBalAfterLvl - 120).toLocaleString()}</b>`));

        const overspend = await executeAtomicWalletChange({
          user: bobFrom,
          coinsDelta: -999999,
          txType: 'Spend',
          description: 'Overspend negative-balance test',
          txKey: `overspend:${suffix}`,
          command: 'test_overspend',
        });
        assert.equal(overspend.ok, false);
        assert.equal(overspend.errorCode, 'insufficient_balance');
        const [bobAfterOverspend] = await db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, bobId)).limit(1);
        assert.equal(bobAfterOverspend.coins, 1500, 'Overspend must not alter balance');

        // ------------------------------------------------------------------
        // SCENARIO 3: Atomic /give Transfer + Matching Give/Receive Ledger Rows
        // ------------------------------------------------------------------
        const giveRes = await runCmd(aliceFrom, `/give @${bobUser} 400`);
        assert.equal(giveRes.out.handled, true);
        assert.ok(giveRes.reply.includes('TRANSACTION COMPLETED'));
        assert.ok(giveRes.reply.includes('$1,900'), 'Recipient Bob balance must be updated to $1,900');

        const aliceLedgerAfterGive = await db
          .select()
          .from(walletLedgerEntries)
          .where(eq(walletLedgerEntries.userId, aliceId));
        const bobLedgerAfterGive = await db
          .select()
          .from(walletLedgerEntries)
          .where(eq(walletLedgerEntries.userId, bobId));
        assert.ok(aliceLedgerAfterGive.some((r) => r.txType === 'Give' && r.amount === -400));
        assert.ok(bobLedgerAfterGive.some((r) => r.txType === 'Receive' && r.amount === 400));

        // ------------------------------------------------------------------
        // SCENARIO 4: Opt-In /rob Virtual Coin Challenge + Cooldown + Ledger
        // ------------------------------------------------------------------
        const robBlocked = await runCmd(aliceFrom, `/rob @${bobUser} 100`);
        assert.equal(robBlocked.out.reason, 'rob_challenger_not_opted_in');
        assert.ok(robBlocked.reply.includes('/rob optin'));

        const optAlice = await runCmd(aliceFrom, '/rob optin');
        assert.equal(optAlice.out.reason, 'rob_opted_in');

        const robTargetNotOpt = await runCmd(aliceFrom, `/rob @${bobUser} 100`);
        assert.equal(robTargetNotOpt.out.reason, 'rob_target_not_opted_in');

        const optBob = await runCmd(bobFrom, '/rob optin');
        assert.equal(optBob.out.reason, 'rob_opted_in');

        const robRun = await runCmd(aliceFrom, `/rob @${bobUser} 150`);
        assert.ok(
          ['rob_win', 'rob_guarded', 'rob_evaded'].includes(robRun.out.reason),
          `Unexpected /rob outcome reason: ${robRun.out.reason}`
        );
        assert.ok(robRun.reply.includes('Previous Balance:'));
        assert.ok(robRun.reply.includes('New Balance:'));

        // Immediate repeat /rob must hit cooldown
        const robCd = await runCmd(aliceFrom, `/rob @${bobUser} 100`);
        assert.equal(robCd.out.reason, 'rob_cooldown');

        // Verify /robstatus, /robhelp, /robhistory, /rob optout
        const robSt = await runCmd(aliceFrom, '/robstatus');
        assert.ok(robSt.reply.toUpperCase().includes('OPTED IN'));
        const robHp = await runCmd(aliceFrom, '/robhelp');
        assert.ok(robHp.reply.toUpperCase().includes('COIN CHALLENGE'));
        const robHist = await runCmd(aliceFrom, '/robhistory');
        assert.equal(robHist.out.handled, true);
        const robOut = await runCmd(bobFrom, '/rob optout');
        assert.equal(robOut.out.reason, 'rob_opted_out');

        // ------------------------------------------------------------------
        // SCENARIO 5: Non-Graphic Anime Duel (/duel, /duelaccept, double-accept guard, /dueldecline, /duelstats, /duelhistory, /topduel)
        // ------------------------------------------------------------------
        const duelChallenge = await runCmd(aliceFrom, `/duel @${bobUser} 200`);
        assert.equal(duelChallenge.out.reason, 'duel_created');
        const duelIdMatch = duelChallenge.reply.match(/#(\d+)/);
        assert.ok(duelIdMatch, `Expected duel ID in: ${duelChallenge.reply}`);
        const duelId = Number(duelIdMatch[1]);

        // Challenger cannot accept own duel
        const selfAccept = await runCmd(aliceFrom, `/duelaccept ${duelId}`);
        assert.equal(selfAccept.out.reason, 'duel_not_opponent');

        // Record pre-duel sum of both balances to verify exact coin conservation (plus any level-up bonus)
        const [aPreDuel] = await db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, aliceId)).limit(1);
        const [bPreDuel] = await db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, bobId)).limit(1);

        const duelAccept = await runCmd(bobFrom, `/duelaccept ${duelId}`);
        assert.equal(duelAccept.out.reason, 'duel_accepted_completed');
        assert.ok(duelAccept.reply.includes('ANIME DUEL #'));

        // Double-accept MUST be blocked with zero second settlement
        const doubleAccept = await runCmd(bobFrom, `/duelaccept ${duelId}`);
        assert.equal(doubleAccept.out.reason, 'duel_already_settled');

        const [aPostDuel] = await db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, aliceId)).limit(1);
        const [bPostDuel] = await db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, bobId)).limit(1);
        const coinDeltaA = aPostDuel.coins - aPreDuel.coins;
        const coinDeltaB = bPostDuel.coins - bPreDuel.coins;
        assert.ok(
          (coinDeltaA >= 200 && coinDeltaB === -200) || (coinDeltaB >= 200 && coinDeltaA === -200),
          `Expected one winner (+200 + optional level-up) and one loser (-200), got deltaA=${coinDeltaA}, deltaB=${coinDeltaB}`
        );

        // Duel decline flow
        await db
          .update(animeDuelStats)
          .set({ lastDuelAt: new Date(Date.now() - 3600_000) })
          .where(inArray(animeDuelStats.telegramUserId, [aliceId, bobId]));
        const duel2 = await runCmd(bobFrom, `/duel @${aliceUser} 100`);
        assert.equal(duel2.out.reason, 'duel_created');
        const duel2Id = Number(duel2.reply.match(/#(\d+)/)![1]);
        const declined = await runCmd(aliceFrom, `/dueldecline ${duel2Id}`);
        assert.equal(declined.out.reason, 'duel_declined');

        const duelStatsRes = await runCmd(aliceFrom, '/duelstats');
        assert.ok(duelStatsRes.reply.includes('ANIME DUEL STATS'));
        const duelHistRes = await runCmd(aliceFrom, '/duelhistory');
        assert.ok(duelHistRes.reply.includes('ANIME DUEL HISTORY'));
        const topDuelRes = await runCmd(aliceFrom, '/topduel');
        assert.ok(topDuelRes.reply.toUpperCase().includes('DUEL'));

        // ------------------------------------------------------------------
        // SCENARIO 6: Duplicate Update / Idempotency Guard
        // ------------------------------------------------------------------
        const dupKey = `idempotency_guard:${suffix}`;
        const firstExec = await executeAtomicWalletChange({
          user: aliceFrom,
          coinsDelta: 123,
          xpDelta: 0,
          txType: 'Earn',
          description: 'Idempotency check',
          txKey: dupKey,
          command: 'test_idempotency',
        });
        assert.equal(firstExec.ok, true);
        assert.equal(firstExec.duplicate, false);

        const secondExec = await executeAtomicWalletChange({
          user: aliceFrom,
          coinsDelta: 123,
          xpDelta: 0,
          txType: 'Earn',
          description: 'Idempotency check replay',
          txKey: dupKey,
          command: 'test_idempotency',
        });
        assert.equal(secondExec.duplicate, true);
        assert.equal(secondExec.newBalance, firstExec.newBalance, 'Replay txKey must never double-credit');

        // ------------------------------------------------------------------
        // SCENARIO 7: Database Failure Rollback & Error Logging
        // ------------------------------------------------------------------
        const balBeforeFail = firstExec.newBalance;
        const failRes = await executeAtomicWalletChange({
          user: aliceFrom,
          coinsDelta: 777,
          xpDelta: 10,
          txType: 'Earn',
          description: 'Simulated DB failure',
          txKey: `db_fail_test:${suffix}`,
          command: 'test_db_failure',
          beforeCommitHook: async () => {
            throw new Error('SIMULATED_DB_FAILURE_ROLLBACK');
          },
        });
        assert.equal(failRes.ok, false);
        assert.equal(failRes.errorCode, 'db_transaction_failed');
        const [aliceAfterFail] = await db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, aliceId)).limit(1);
        assert.equal(aliceAfterFail.coins, balBeforeFail, 'Rolled-back transaction must never alter balance');
        const errRows = await db
          .select()
          .from(walletLedgerErrors)
          .where(eq(walletLedgerErrors.telegramUserId, aliceId));
        assert.ok(errRows.some((e) => e.command === 'test_db_failure'));

        // ------------------------------------------------------------------
        // SCENARIO 8: Concurrent Transactions Race-Condition Safety (SELECT ... FOR UPDATE)
        // ------------------------------------------------------------------
        await db.update(tgUserProfiles).set({ coins: 300 }).where(eq(tgUserProfiles.telegramUserId, bobId));
        const concurrentDebits = await Promise.all(
          [1, 2, 3, 4, 5].map((n) =>
            executeAtomicWalletChange({
              user: bobFrom,
              coinsDelta: -100,
              xpDelta: 0,
              txType: 'Spend',
              description: `Concurrent spend #${n}`,
              txKey: `conc_debit:${suffix}:${n}`,
              command: 'test_concurrency',
            })
          )
        );
        const succeededDebits = concurrentDebits.filter((r) => r.ok).length;
        const rejectedDebits = concurrentDebits.filter((r) => !r.ok).length;
        assert.equal(succeededDebits, 3, 'Exactly 3 of 5 $100 debits may succeed against a $300 balance');
        assert.equal(rejectedDebits, 2, 'Remaining 2 concurrent debits must cleanly fail');
        const [bobAfterConc] = await db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, bobId)).limit(1);
        assert.equal(bobAfterConc.coins, 0, 'Concurrent debits must never produce a negative balance');

        // Concurrent opposing transfers (Alice <-> Bob) — deadlock-safe ordered locks
        await db.update(tgUserProfiles).set({ coins: 500 }).where(eq(tgUserProfiles.telegramUserId, bobId));
        const [aPreConc] = await db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, aliceId)).limit(1);
        const [t1, t2] = await Promise.all([
          executeAtomicTransfer({
            sender: aliceFrom,
            recipient: bobFrom,
            amount: 100,
            baseTxKey: `conc_ab:${suffix}`,
            senderTxType: 'Give',
            recipientTxType: 'Receive',
            senderDescription: 'Concurrent A->B',
            recipientDescription: 'Concurrent A->B',
            command: 'give',
          }),
          executeAtomicTransfer({
            sender: bobFrom,
            recipient: aliceFrom,
            amount: 40,
            baseTxKey: `conc_ba:${suffix}`,
            senderTxType: 'Give',
            recipientTxType: 'Receive',
            senderDescription: 'Concurrent B->A',
            recipientDescription: 'Concurrent B->A',
            command: 'give',
          }),
        ]);
        assert.equal(t1.ok, true);
        assert.equal(t2.ok, true);
        const [aPostConc] = await db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, aliceId)).limit(1);
        const [bPostConc] = await db.select().from(tgUserProfiles).where(eq(tgUserProfiles.telegramUserId, bobId)).limit(1);
        assert.equal(aPostConc.coins, aPreConc.coins - 100 + 40);
        assert.equal(bPostConc.coins, 500 + 100 - 40);

        // ------------------------------------------------------------------
        // SCENARIO 10: Live Ledger Commands + Admin Economy Panel RBAC
        // ------------------------------------------------------------------
        for (const ledgerCmd of ['/transactions', '/history', '/earnings', '/spending', '/lasttransaction']) {
          const res = await runCmd(aliceFrom, ledgerCmd, 'private');
          assert.equal(res.out.handled, true, `${ledgerCmd} must be handled`);
          assert.ok(res.reply.length > 20, `${ledgerCmd} must render real ledger rows`);
        }

        // Strict RBAC on admin economy commands
        for (const adminCmd of ['/economyadmin', '/walletstats', '/coinledger', '/economysettings', '/economyerrors']) {
          const denied = await runCmd(aliceFrom, adminCmd, 'private');
          assert.ok(denied.out.reason.endsWith('_denied'), `Member must be denied on ${adminCmd}, got: ${denied.out.reason}`);

          const allowed = await runCmd(ownerFrom, adminCmd, 'private');
          assert.equal(allowed.out.handled, true);
          assert.ok(!allowed.out.reason.endsWith('_denied'), `Owner must be allowed on ${adminCmd}, got: ${allowed.out.reason}`);
        }

        // Verify econ:* callback query works
        const cbWallet = await handleTelegramCallbackQuery(-979000 - suffix, {
          id: `cb_econ_wallet_${suffix}`,
          from: { ...aliceFrom, is_bot: false },
          message: { message_id: 777, chat: { id: aliceUid, type: 'private' } },
          data: 'econ:wallet',
        });
        assert.equal(cbWallet.handled, true);
        assert.equal(cbWallet.reason, 'econ_wallet_refreshed');

        // Verify canonical formula consistency across all XP boundaries
        assert.equal(computeLiveLevelProgress(0).level, 1);
        assert.equal(computeLiveLevelProgress(49).level, 1);
        assert.equal(computeLiveLevelProgress(50).level, 2);
        assert.equal(computeLiveLevelProgress(200).level, 3);
        assert.equal(computeLiveLevelProgress(450).level, 4);
      }
    );
  } finally {
    // Full cleanup of isolated synthetic test rows
    await db.delete(animeDuels).where(or(inArray(animeDuels.challengerId, testUserIds), inArray(animeDuels.opponentId, testUserIds))).catch(() => {});
    await db.delete(animeDuelStats).where(inArray(animeDuelStats.telegramUserId, testUserIds)).catch(() => {});
    await db.delete(robChallengeProfiles).where(inArray(robChallengeProfiles.telegramUserId, testUserIds)).catch(() => {});
    await db.delete(walletLedgerErrors).where(inArray(walletLedgerErrors.telegramUserId, testUserIds)).catch(() => {});
    await db.delete(walletLedgerEntries).where(inArray(walletLedgerEntries.userId, testUserIds)).catch(() => {});
    await db.delete(dailyRewardClaims).where(inArray(dailyRewardClaims.telegramUserId, testUserIds)).catch(() => {});
    await db
      .delete(tgEconomyTransactions)
      .where(
        or(
          inArray(tgEconomyTransactions.fromTelegramId, testUserIds),
          inArray(tgEconomyTransactions.toTelegramId, testUserIds)
        )
      )
      .catch(() => {});
    await db.delete(tgUserProfiles).where(inArray(tgUserProfiles.telegramUserId, testUserIds)).catch(() => {});
  }

  // Final Preservation Proof: existing production user balances & historical transactions 100% untouched
  const [prodProfilesAfter] = await db
    .select({
      count: sql<number>`count(*)::int`,
      sumCoins: sql<string>`coalesce(sum(${tgUserProfiles.coins}), 0)::text`,
    })
    .from(tgUserProfiles)
    .where(notInArray(tgUserProfiles.telegramUserId, testUserIds));
  const [prodTxAfter] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(tgEconomyTransactions);

  assert.equal(prodProfilesAfter.count, prodProfilesBefore.count, 'Production profile count must be untouched');
  assert.equal(prodProfilesAfter.sumCoins, prodProfilesBefore.sumCoins, 'Production total coins must be untouched');
  assert.equal(prodTxAfter.count, prodTxBefore.count, 'Historical tg_economy_transactions count must be untouched');
});

test('Advanced Group Management, Anti-Flood, Filters, Federation, Config & Legal File Search are DB-persisted and isolated', async () => {
  const { handleTelegramCommandUpdate } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');
  const { db } = await import('../src/db/index.ts');
  const {
    federationAdmins,
    federationBans,
    federationMembers,
    federations,
    groupFiles,
    groupFilters,
    groupFloodConfigs,
    groupLogConfig,
    groupMessagePolicies,
    groupReports,
    groups,
    groupSettings,
    moderationLogs,
    tgGroupSecurityConfig,
  } = await import('../src/db/schema.ts');
  const { eq } = await import('drizzle-orm');

  const suffix = Math.floor(Math.random() * 100000);
  const chatAId = -1009988100000 - suffix;
  const chatBId = -1009988200000 - suffix;
  const adminUid = 90001000 + suffix;
  const memberUid = 90002000 + suffix;
  const targetUid = 90003000 + suffix;

  const [groupA] = await db
    .insert(groups)
    .values({
      telegramChatId: String(chatAId),
      title: `Mgmt Test A ${suffix}`,
      isActive: true,
      rankingEnabled: true,
      canDeleteMessages: true,
      canRestrictMembers: true,
      canPinMessages: true,
      memberCount: 25,
    })
    .returning();

  const [groupB] = await db
    .insert(groups)
    .values({
      telegramChatId: String(chatBId),
      title: `Mgmt Test B ${suffix}`,
      isActive: true,
      rankingEnabled: true,
      canDeleteMessages: true,
      canRestrictMembers: true,
      memberCount: 12,
    })
    .returning();

  let createdFedId: number | null = null;
  let seq = 1;
  const dryRunCapture: {
    messages: Array<{ chatId: number | string; text: string }>;
    simulatedMemberStatus: 'member' | 'administrator' | 'creator';
  } = {
    messages: [],
    simulatedMemberStatus: 'member',
  };

  const runGroupCmd = async (
    chatId: number,
    grp: typeof groupA,
    fromId: number,
    text: string,
    extra: Record<string, unknown> = {}
  ) => {
    const nowTs = Math.floor(Date.now() / 1000);
    const out = await handleTelegramCommandUpdate({
      updateId: -998000 - suffix - seq++,
      message: {
        message_id: 200 + seq,
        date: nowTs,
        chat: { id: chatId, type: 'supergroup', title: grp.title },
        from: {
          id: fromId,
          is_bot: false,
          first_name: fromId === adminUid ? 'AdminUser' : 'NormalUser',
          username: fromId === adminUid ? `adm_${suffix}` : `mem_${suffix}`,
        },
        text,
        ...extra,
      },
      ensureGroupRegistered: async (cid) => (cid === String(chatAId) ? groupA : groupB),
    });
    return { out, reply: dryRunCapture.messages.at(-1)?.text || '' };
  };

  try {
    await runWithBotContext(
      {
        isClone: false,
        botId: null,
        telegramBotId: null,
        username: 'cchatfightbot',
        firstName: 'KRISH BOT',
        displayName: 'KRISH BOT',
        rawToken: '123456:TEST_TOKEN',
        ownerUid: null,
        ownerTelegramId: '999999999', // distinct from both adminUid and memberUid
        cloneAdminTelegramIds: [],
        welcomeMessage: '',
        broadcastFooter: '',
        allowGroupBroadcast: true,
        allowChannelBroadcast: true,
        maintenanceEnabled: false,
        maintenanceMessage: '',
        enabledModules: DEFAULT_CLONE_MODULES,
        dryRunCapture,
      },
      async () => {
        // 1. Non-admin member MUST be denied on admin-protected settings commands
        dryRunCapture.simulatedMemberStatus = 'member';
        for (const deniedCmd of ['/floodlimit 8 10', '/spamlimit 5', '/stopall', '/autofilter off', '/setlang hi', '/setlog here', '/configimport']) {
          const res = await runGroupCmd(chatAId, groupA, memberUid, deniedCmd);
          assert.equal(res.out.handled, true, `${deniedCmd} must reply with permission denial`);
          assert.ok(/admin|owner|permission/i.test(res.reply), `Expected admin denial for ${deniedCmd}, got: ${res.reply}`);
        }

        // 2. Promote test actor to verified group creator for real admin operations
        dryRunCapture.simulatedMemberStatus = 'creator';

        const fl = await runGroupCmd(chatAId, groupA, adminUid, '/floodlimit 7 15 25');
        assert.equal(fl.out.handled, true);
        assert.ok(fl.reply.includes('7'));
        const [flRow] = await db.select().from(groupFloodConfigs).where(eq(groupFloodConfigs.telegramChatId, String(chatAId))).limit(1);
        assert.equal(flRow?.maxCommands, 7);
        assert.equal(flRow?.windowSeconds, 15);
        assert.equal(flRow?.blockMinutes, 25);

        const sl = await runGroupCmd(chatAId, groupA, adminUid, '/spamlimit 9');
        assert.equal(sl.out.handled, true);
        const [polRow] = await db.select().from(groupMessagePolicies).where(eq(groupMessagePolicies.telegramChatId, String(chatAId))).limit(1);
        assert.equal(polRow?.slowModeSeconds, 9);

        const lk = await runGroupCmd(chatAId, groupA, adminUid, '/lock photos');
        assert.equal(lk.out.handled, true);
        const lkt = await runGroupCmd(chatAId, groupA, memberUid, '/locktypes');
        assert.equal(lkt.out.handled, true);
        assert.ok(lkt.reply.includes('photos') && lkt.reply.includes('LOCKED'));

        // 3. Filters: /filter -> /stop <keyword> -> /stopall -> /autofilter off/on
        await runGroupCmd(chatAId, groupA, adminUid, '/filter hello Konnichiwa');
        await runGroupCmd(chatAId, groupA, adminUid, '/filter rules Read pinned rules');
        const stopOne = await runGroupCmd(chatAId, groupA, adminUid, '/stop hello');
        assert.equal(stopOne.out.handled, true);
        assert.ok(stopOne.reply.includes('FILTER REMOVED'));
        const remaining = await db.select().from(groupFilters).where(eq(groupFilters.groupId, groupA.id));
        assert.equal(remaining.length, 1);
        assert.equal(remaining[0]?.keyword, 'rules');

        const stopAllRes = await runGroupCmd(chatAId, groupA, adminUid, '/stopall');
        assert.equal(stopAllRes.out.handled, true);
        assert.ok(stopAllRes.reply.includes('1'));
        const afterStopAll = await db.select().from(groupFilters).where(eq(groupFilters.groupId, groupA.id));
        assert.equal(afterStopAll.length, 0);

        const afOff = await runGroupCmd(chatAId, groupA, adminUid, '/autofilter off');
        assert.ok(afOff.reply.includes('DISABLED'));
        const [setAfterAf] = await db.select().from(groupSettings).where(eq(groupSettings.groupId, groupA.id)).limit(1);
        assert.equal((setAfterAf?.locks as Record<string, boolean>)?.autoFilterDisabled, true);
        await runGroupCmd(chatAId, groupA, adminUid, '/autofilter on');

        // 4. Welcome format, preview, staff, bots, invitelink, admincache & report
        const wf = await runGroupCmd(chatAId, groupA, memberUid, '/welcomeformat');
        assert.ok(wf.reply.includes('{user}') && wf.reply.includes('{count}'));
        const pw = await runGroupCmd(chatAId, groupA, memberUid, '/previewwelcome');
        assert.ok(pw.reply.includes(groupA.title));
        const st = await runGroupCmd(chatAId, groupA, memberUid, '/staff');
        assert.ok(st.reply.includes('GROUP STAFF DIRECTORY'));
        const bt = await runGroupCmd(chatAId, groupA, memberUid, '/bots');
        assert.ok(bt.reply.includes('GROUP BOTS ROSTER'));
        const il = await runGroupCmd(chatAId, groupA, adminUid, '/invitelink');
        assert.ok(il.reply.includes('t.me/+dryrun_primary_'));
        const ac = await runGroupCmd(chatAId, groupA, adminUid, '/admincache');
        assert.ok(ac.reply.includes('ADMIN CACHE REFRESHED'));

        const rep = await runGroupCmd(chatAId, groupA, memberUid, '/report Suspicious promotional link', {
          reply_to_message: {
            message_id: 999,
            from: { id: targetUid, first_name: 'Spammer', username: `spam_${suffix}` },
          },
        });
        assert.equal(rep.out.handled, true);
        assert.ok(rep.reply.includes('REPORT SUBMITTED'));

        // 5. Federation CRUD, group membership, fedadmins, fban & unfban
        const nf = await runGroupCmd(chatAId, groupA, adminUid, `/newfed AnimeGuard_${suffix}`);
        assert.equal(nf.out.handled, true);
        const fedMatch = nf.reply.match(/Federation ID:<\/b>\s*<code>(\d+)<\/code>/i);
        assert.ok(fedMatch?.[1], `Expected federation ID in reply: ${nf.reply}`);
        createdFedId = Number(fedMatch[1]);

        const jf = await runGroupCmd(chatAId, groupA, adminUid, `/joinfed ${createdFedId}`);
        assert.ok(jf.reply.includes('JOINED FEDERATION'));
        const fi = await runGroupCmd(chatAId, groupA, memberUid, '/fedinfo');
        assert.ok(fi.reply.includes(`AnimeGuard_${suffix}`));
        const flist = await runGroupCmd(chatAId, groupA, memberUid, '/fedlist');
        assert.ok(flist.reply.includes(`#${createdFedId}`));

        const faAdd = await runGroupCmd(chatAId, groupA, adminUid, `/fedadmins add ${memberUid}`);
        assert.ok(faAdd.reply.includes('FED ADMIN PROMOTED'));
        const fb = await runGroupCmd(chatAId, groupA, adminUid, `/fban ${targetUid} Repeated spam`);
        assert.ok(fb.reply.includes('FEDERATION BAN ISSUED'));
        const ufb = await runGroupCmd(chatAId, groupA, adminUid, `/unfban ${targetUid}`);
        assert.ok(ufb.reply.includes('FEDERATION BAN LIFTED'));
        await runGroupCmd(chatAId, groupA, adminUid, `/fedadmins remove ${memberUid}`);
        await runGroupCmd(chatAId, groupA, adminUid, '/leavefed');

        // 6. Advanced Group Config & Isolation (/setlang, /setlog, /logchannel, /setdescription, /configexport, /configimport)
        await runGroupCmd(chatAId, groupA, adminUid, '/setlang hi');
        await runGroupCmd(chatAId, groupA, adminUid, '/setlog here');
        const lc = await runGroupCmd(chatAId, groupA, adminUid, '/logchannel');
        assert.ok(lc.reply.includes(String(chatAId)));
        const sd = await runGroupCmd(chatAId, groupA, adminUid, '/setdescription Clean Anime Community');
        assert.ok(sd.reply.includes('GROUP DESCRIPTION UPDATED'));
        const ce = await runGroupCmd(chatAId, groupA, adminUid, '/configexport');
        assert.ok(ce.reply.includes('[DOCUMENT:'));

        const sampleConfigJson = JSON.stringify({
          schemaVersion: 1,
          settings: { rulesText: 'Respect everyone in group B!' },
          filters: [{ keyword: 'guide', responseText: 'Read pinned guide!' }],
        });
        const ciPreview = await runGroupCmd(chatBId, groupB, adminUid, `/configimport ${sampleConfigJson}`);
        assert.ok(ciPreview.reply.includes('CONFIG IMPORT PREVIEW'));
        const ciApply = await runGroupCmd(chatBId, groupB, adminUid, `/configimport --confirm ${sampleConfigJson}`);
        assert.ok(ciApply.reply.includes('CONFIG IMPORTED SUCCESSFULLY'));

        // Verify groupA's language & rules remain completely isolated from groupB
        const [secA] = await db.select().from(tgGroupSecurityConfig).where(eq(tgGroupSecurityConfig.chatId, String(chatAId))).limit(1);
        const [setB] = await db.select().from(groupSettings).where(eq(groupSettings.groupId, groupB.id)).limit(1);
        assert.equal(secA?.language, 'hi');
        assert.equal(setB?.rulesText, 'Respect everyone in group B!');

        // 7. Legal Group File Indexing, Search & Per-Group Isolation (/files, /searchfile, /fileinfo)
        const addFileRes = await runGroupCmd(chatAId, groupA, adminUid, '/files add document Community Handbook', {
          reply_to_message: {
            message_id: 888,
            document: {
              file_id: `file_doc_${suffix}`,
              file_unique_id: `uniq_${suffix}`,
              file_name: 'handbook.pdf',
              mime_type: 'application/pdf',
              file_size: 204800,
            },
          },
        });
        assert.ok(addFileRes.reply.includes('AUTHORIZED FILE INDEXED'));
        const fileIdMatch = addFileRes.reply.match(/#(\d+)/);
        assert.ok(fileIdMatch?.[1]);
        const indexedFileId = Number(fileIdMatch[1]);

        const searchRes = await runGroupCmd(chatAId, groupA, memberUid, '/searchfile Handbook');
        assert.ok(searchRes.reply.includes('Community Handbook'));
        const searchOrigRes = await runGroupCmd(chatAId, groupA, memberUid, '/searchfile handbook.pdf');
        assert.ok(searchOrigRes.reply.includes('Community Handbook'));
        const infoA = await runGroupCmd(chatAId, groupA, memberUid, `/fileinfo ${indexedFileId}`);
        assert.ok(infoA.reply.includes('Community Handbook'));

        // Anonymous Group Admin (@GroupAnonymousBot with sender_chat matching chatId)
        const anonSetLang = await runGroupCmd(chatAId, groupA, 1087968824, '/setlang hinglish', {
          sender_chat: { id: chatAId, type: 'supergroup', title: 'Group A' },
        });
        assert.ok(anonSetLang.reply.includes('hinglish'));

        // Cross-group privacy check: groupB MUST NOT see groupA's private file!
        const infoCross = await runGroupCmd(chatBId, groupB, memberUid, `/fileinfo ${indexedFileId}`);
        assert.ok(infoCross.reply.includes('FILE NOT FOUND'));

        // Cleanup federation via /delfed
        const df = await runGroupCmd(chatAId, groupA, adminUid, `/delfed ${createdFedId}`);
        assert.ok(df.reply.includes('FEDERATION DELETED'));
        createdFedId = null;
      }
    );
  } finally {
    if (createdFedId !== null) {
      await db.delete(federationMembers).where(eq(federationMembers.federationId, createdFedId)).catch(() => {});
      await db.delete(federationAdmins).where(eq(federationAdmins.federationId, createdFedId)).catch(() => {});
      await db.delete(federationBans).where(eq(federationBans.federationId, createdFedId)).catch(() => {});
      await db.delete(federations).where(eq(federations.id, createdFedId)).catch(() => {});
    }
    for (const cid of [String(chatAId), String(chatBId)]) {
      await db.delete(groupFiles).where(eq(groupFiles.telegramChatId, cid)).catch(() => {});
      await db.delete(groupLogConfig).where(eq(groupLogConfig.telegramChatId, cid)).catch(() => {});
      await db.delete(groupFloodConfigs).where(eq(groupFloodConfigs.telegramChatId, cid)).catch(() => {});
      await db.delete(groupMessagePolicies).where(eq(groupMessagePolicies.telegramChatId, cid)).catch(() => {});
      await db.delete(tgGroupSecurityConfig).where(eq(tgGroupSecurityConfig.chatId, cid)).catch(() => {});
      await db.delete(moderationLogs).where(eq(moderationLogs.telegramChatId, cid)).catch(() => {});
    }
    await db.delete(groupReports).where(eq(groupReports.groupId, groupA.id)).catch(() => {});
    await db.delete(groupFilters).where(eq(groupFilters.groupId, groupA.id)).catch(() => {});
    await db.delete(groupFilters).where(eq(groupFilters.groupId, groupB.id)).catch(() => {});
    await db.delete(groups).where(eq(groups.id, groupA.id)).catch(() => {});
    await db.delete(groups).where(eq(groups.id, groupB.id)).catch(() => {});
  }
});

test('Advanced Protection & Advanced Quiz System end-to-end persistence, routing, PDF, AI safety, and registry integrity', async () => {
  const { ALL_BOT_COMMAND_NAMES, BOT_COMMAND_REGISTRY } = await import('../src/server/bot-registry.ts');
  const { handleTelegramCommandUpdate, handleTelegramCallbackQuery } = await import('../src/server/bot-commands.ts');
  const { DEFAULT_CLONE_MODULES, runWithBotContext } = await import('../src/server/bot-context.ts');
  const { processTelegramWebhookUpdate } = await import('../src/server/ranking.ts');
  const {
    ADVANCED_PROTECTION_COMMANDS,
    clearGroupProtectionCaches,
    getGroupProtectionConfig,
  } = await import('../src/server/advanced-protection-system.ts');
  const {
    ALL_QUIZ_COMMAND_NAMES,
    clearQuizRuntimeCaches,
    executeScheduledQuizTask,
    getActiveQuizRunnerSession,
    getQuizById,
  } = await import('../src/server/advanced-quiz-system.ts');
  const { extractTextFromPdfOrTextBuffer, generateQuizPdfBuffer } = await import('../src/server/quiz-pdf-and-ai.ts');
  const { db } = await import('../src/db/index.ts');
  const { groups, systemSettings, tgScheduledTasks } = await import('../src/db/schema.ts');
  const { and, eq, like } = await import('drizzle-orm');

  // 1. Registry must have zero duplicates across 1180+ commands
  assert.equal(ALL_BOT_COMMAND_NAMES.size, BOT_COMMAND_REGISTRY.length, 'BOT_COMMAND_REGISTRY has duplicate commands');
  for (const cmd of ADVANCED_PROTECTION_COMMANDS) {
    assert.ok(ALL_BOT_COMMAND_NAMES.has(cmd), `Protection command /${cmd} missing from registry`);
  }
  for (const cmd of ALL_QUIZ_COMMAND_NAMES) {
    assert.ok(ALL_BOT_COMMAND_NAMES.has(cmd), `Quiz command /${cmd} missing from registry`);
  }

  const suffix = Date.now() % 1_000_000;
  const chatId = -1009988000 - suffix;
  const unauthChatId = -1009977000 - suffix;
  const adminUid = 9100000 + suffix;
  const playerUid = 9200000 + suffix;
  let updateSeq = 80000000 + suffix * 100;

  const [grp] = await db
    .insert(groups)
    .values({
      telegramChatId: String(chatId),
      title: `QuizProtect Test Group ${suffix}`,
      category: 'Test',
      countryCode: 'IN',
      isActive: true,
      rankingEnabled: true,
      botStatus: 'administrator',
      canDeleteMessages: true,
      canRestrictMembers: true,
      canPinMessages: true,
      memberCount: 25,
    })
    .returning();

  const createdQuizIds: string[] = [];
  const dryRunMessages: Array<{ chatId: number | string; text: string }> = [];

  try {
    const runCtx = async (
      senderId: number,
      memberStatus: 'administrator' | 'member',
      fn: () => Promise<void>
    ) => {
      await runWithBotContext(
        {
          isClone: false,
          botId: null,
          telegramBotId: null,
          username: 'cchatfightbot',
          firstName: 'KRISH BOT',
          displayName: 'KRISH BOT',
          rawToken: '123456:TEST_TOKEN',
          ownerUid: null,
          ownerTelegramId: '70000001',
          cloneAdminTelegramIds: [],
          welcomeMessage: '',
          broadcastFooter: '',
          allowGroupBroadcast: true,
          allowChannelBroadcast: true,
          maintenanceEnabled: false,
          maintenanceMessage: '',
          enabledModules: DEFAULT_CLONE_MODULES,
          dryRunCapture: {
            messages: dryRunMessages,
            simulatedMemberStatus: memberStatus,
          },
        },
        async () => {
          void senderId;
          await fn();
        }
      );
    };

    const sendGroupCmd = async (uid: number, role: 'administrator' | 'member', text: string, extra?: Record<string, unknown>) => {
      const before = dryRunMessages.length;
      let outcome: Awaited<ReturnType<typeof handleTelegramCommandUpdate>> | undefined;
      await runCtx(uid, role, async () => {
        outcome = await handleTelegramCommandUpdate({
          updateId: ++updateSeq,
          message: {
            message_id: updateSeq,
            date: Math.floor(Date.now() / 1000),
            chat: { id: chatId, type: 'supergroup', title: grp.title },
            from: { id: uid, is_bot: false, first_name: uid === adminUid ? 'AdminUser' : 'StudentA', username: uid === adminUid ? 'adminuser' : 'studenta' },
            text,
            ...extra,
          } as never,
          ensureGroupRegistered: async () => grp,
        });
      });
      const slice = dryRunMessages.slice(before).map((m) => m.text);
      return {
        outcome: outcome!,
        replies: slice.join('\n'),
        docs: slice.filter((t) => t.startsWith('[DOCUMENT:')),
      };
    };

    // --- PART A: ADVANCED PROTECTION SYSTEM ---
    const pOn = await sendGroupCmd(adminUid, 'administrator', '/protection on');
    assert.equal(pOn.outcome.handled, true);
    const pWord = await sendGroupCmd(adminUid, 'administrator', '/blockword badpromo');
    assert.ok(pWord.replies.includes('badpromo'));
    const pLink = await sendGroupCmd(adminUid, 'administrator', '/allowlink wikipedia.org');
    assert.ok(pLink.replies.includes('wikipedia.org'));
    const pPhoto = await sendGroupCmd(adminUid, 'administrator', '/antiphoto on');
    assert.equal(pPhoto.outcome.handled, true);
    const pSpam = await sendGroupCmd(adminUid, 'administrator', '/spamaction warn');
    assert.ok(pSpam.replies.includes('WARN'));
    const pFlood = await sendGroupCmd(adminUid, 'administrator', '/floodaction mute');
    assert.ok(pFlood.replies.includes('MUTE'));
    const pTrust = await sendGroupCmd(adminUid, 'administrator', `/trusted ${playerUid}`);
    assert.ok(pTrust.replies.includes(String(playerUid)));

    clearGroupProtectionCaches();
    const protCfg = await getGroupProtectionConfig(String(chatId));
    assert.equal(protCfg.protectionEnabled, true);
    assert.ok(protCfg.allowedDomains.includes('wikipedia.org'));
    assert.equal(protCfg.antiPhoto, true);
    assert.equal(protCfg.spamAction, 'warn');
    assert.equal(protCfg.floodAction, 'mute');

    // Reset requires confirmation
    const pResetPrompt = await sendGroupCmd(adminUid, 'administrator', '/protection reset');
    assert.ok(pResetPrompt.replies.includes('CONFIRM'));
    const pResetConfirm = await sendGroupCmd(adminUid, 'administrator', '/protection reset confirm');
    assert.ok(pResetConfirm.replies.includes('RESET'));

    // --- PART B: ADVANCED QUIZ SYSTEM ---
    // 1. /create + multi-question input with ✅ + /done
    const cStart = await sendGroupCmd(adminUid, 'administrator', '/create Science Olympiad');
    assert.equal(cStart.outcome.handled, true);
    assert.ok(cStart.replies.includes('Science Olympiad'));

    await runCtx(adminUid, 'administrator', async () => {
      const qMsg = await processTelegramWebhookUpdate({
        update_id: ++updateSeq,
        message: {
          message_id: updateSeq,
          date: Math.floor(Date.now() / 1000),
          chat: { id: chatId, type: 'supergroup', title: grp.title },
          from: { id: adminUid, first_name: 'AdminUser' },
          text: [
            'What is the chemical symbol of Water?',
            'A) O2',
            'B) H2O ✅',
            'C) CO2',
            'D) NaCl',
            '',
            'Which planet is closest to the Sun?',
            'A) Mercury ✅',
            'B) Venus',
            'C) Earth',
            'D) Mars',
          ].join('\n'),
        },
      });
      assert.equal(qMsg.handled, true);
    });

    const cDone = await sendGroupCmd(adminUid, 'administrator', '/done');
    assert.equal(cDone.outcome.handled, true);
    const quizIdMatch = cDone.replies.match(/#(\d+)/);
    assert.ok(quizIdMatch?.[1], 'Saved quiz ID must be returned');
    const qid = quizIdMatch[1];
    createdQuizIds.push(qid);

    // Reload directly from PostgreSQL after clearing memory cache
    clearQuizRuntimeCaches();
    const savedQuiz = await getQuizById(qid);
    assert.ok(savedQuiz && savedQuiz.questions.length === 2);
    assert.equal(savedQuiz.questions[0].correctIndex, 1);

    // 2. Edit + StopEdit
    const eStart = await sendGroupCmd(adminUid, 'administrator', `/edit ${qid}`);
    assert.ok(eStart.replies.includes(`EDITING QUIZ #${qid}`));
    const eStop = await sendGroupCmd(adminUid, 'administrator', '/stopedit');
    assert.ok(eStop.replies.includes('EDIT SESSION SAVED'));

    // 3. Test Series PDF + HTML + PDF Text Extraction round-trip
    const wmRes = await sendGroupCmd(adminUid, 'administrator', '/setwatermark KRISH ACADEMY');
    assert.ok(wmRes.replies.includes('KRISH ACADEMY'));
    const tsrRes = await sendGroupCmd(adminUid, 'administrator', `/testseries ${qid} --key --color emerald --title Practice Set`);
    assert.ok(tsrRes.docs.length >= 1);
    const pdfBuf = await generateQuizPdfBuffer({ quiz: savedQuiz!, watermarkText: 'KRISH ACADEMY', highlightColor: 'emerald' });
    assert.ok(pdfBuf.subarray(0, 5).toString('ascii') === '%PDF-');
    const pdfExtract = extractTextFromPdfOrTextBuffer(pdfBuf, 'test.pdf', 'application/pdf');
    assert.equal(pdfExtract.ok, true);
    if (pdfExtract.ok) {
      assert.ok(pdfExtract.text.includes('Science Olympiad') || pdfExtract.text.includes('Water'));
    }

    // 4. Paid group access /add & /rem + block unauthorized group
    const addRes = await sendGroupCmd(adminUid, 'administrator', `/add ${qid} ${unauthChatId}`);
    assert.ok(addRes.replies.includes(String(unauthChatId)));
    const denyStart = await (async () => {
      const before = dryRunMessages.length;
      await runCtx(playerUid, 'member', async () => {
        await handleTelegramCommandUpdate({
          updateId: ++updateSeq,
          message: {
            message_id: updateSeq,
            date: Math.floor(Date.now() / 1000),
            chat: { id: chatId, type: 'supergroup', title: grp.title },
            from: { id: playerUid, first_name: 'StudentA' },
            text: `/start ${qid}`,
          } as never,
          ensureGroupRegistered: async () => grp,
        });
      });
      return dryRunMessages.slice(before).map((m) => m.text).join('\n');
    })();
    assert.ok(denyStart.includes('PAID QUIZ ACCESS REQUIRED'));
    await sendGroupCmd(adminUid, 'administrator', `/add ${qid} here`);

    // 5. Runner (/start, /fast, /pause, /resume, qz:ans wrong answer negative marking, /stop, /leaders, /hard, /revision, /html, /pdf)
    const runStart = await sendGroupCmd(adminUid, 'administrator', `/start ${qid}`);
    assert.equal(runStart.outcome.handled, true);
    const liveSess = await getActiveQuizRunnerSession(String(chatId));
    assert.ok(liveSess && liveSess.status === 'running');

    await runCtx(playerUid, 'member', async () => {
      // Choose WRONG option 0 (correctIndex is 1) -> negative mark -0.25 & mistake recorded
      const cbRes = await handleTelegramCallbackQuery(++updateSeq, {
        id: `cb_${++updateSeq}`,
        from: { id: playerUid, first_name: 'StudentA', username: 'studenta' },
        message: { message_id: updateSeq, chat: { id: chatId, type: 'supergroup' } },
        data: `qz:ans:${liveSess.sessionId}:0:0`,
      });
      assert.equal(cbRes.handled, true);
    });

    await sendGroupCmd(adminUid, 'administrator', '/fast');
    await sendGroupCmd(adminUid, 'administrator', '/pause');
    const pausedSess = await getActiveQuizRunnerSession(String(chatId));
    assert.equal(pausedSess?.status, 'paused');
    await sendGroupCmd(adminUid, 'administrator', '/resume');
    await sendGroupCmd(adminUid, 'administrator', '/stop');
    assert.equal(await getActiveQuizRunnerSession(String(chatId)), null);

    const leadersRes = await sendGroupCmd(playerUid, 'member', `/leaders ${qid}`);
    assert.ok(leadersRes.replies.includes('StudentA'));
    const hardRes = await sendGroupCmd(playerUid, 'member', `/hard ${qid}`);
    assert.ok(hardRes.replies.includes('miss rate'));
    const htmlRes = await sendGroupCmd(playerUid, 'member', `/html ${qid}`);
    assert.ok(htmlRes.docs.some((d) => d.includes('.html')));

    // 6. Encrypted AI Key Management + Honest AI Error on missing/invalid key
    const setKeyRes = await sendGroupCmd(adminUid, 'administrator', '/setkey gemini AIzaSyTestFakeKeyDoNotCallLive12345');
    assert.ok(setKeyRes.replies.includes('ENCRYPTED'));
    assert.equal(setKeyRes.replies.includes('DoNotCallLive12345'), false, 'Plaintext key must never appear in reply');
    await sendGroupCmd(adminUid, 'administrator', '/delkey all');
    const aiNoKey = await sendGroupCmd(adminUid, 'administrator', '/aiquiz Physics');
    assert.ok(aiNoKey.replies.includes('FAILED') || aiNoKey.replies.includes('No Gemini'));

    // 7. Persistent Scheduling & Atomic Execution
    const schedRes = await sendGroupCmd(adminUid, 'administrator', `/schedule ${qid} 23:55 UTC`);
    assert.ok(schedRes.replies.includes('SCHEDULED'));
    const viewSched = await sendGroupCmd(adminUid, 'administrator', '/viewschedule');
    assert.ok(viewSched.replies.includes(`#${qid}`));

    const schedRows = await db
      .select()
      .from(tgScheduledTasks)
      .where(and(eq(tgScheduledTasks.chatId, String(chatId)), eq(tgScheduledTasks.taskType, 'quiz_schedule')));
    assert.equal(schedRows.length, 1);
    await runCtx(adminUid, 'administrator', async () => {
      await executeScheduledQuizTask(schedRows[0]);
    });
    assert.ok(await getActiveQuizRunnerSession(String(chatId)));
    await sendGroupCmd(adminUid, 'administrator', '/stop');

    // 8. Mix & Batch & Delete
    const mixRes = await sendGroupCmd(adminUid, 'administrator', `/mix 2 ${qid} ${qid}`);
    const mixId = mixRes.replies.match(/QUIZ #(\d+)/)?.[1];
    if (mixId) createdQuizIds.push(mixId);
    const batchRes = await sendGroupCmd(adminUid, 'administrator', `/createbatch Foundation Batch | ${qid}`);
    assert.ok(batchRes.replies.includes('Foundation Batch'));
    const delRes = await sendGroupCmd(adminUid, 'administrator', `/del ${qid}`);
    assert.ok(delRes.replies.includes('QUIZ DELETED'));
  } finally {
    clearQuizRuntimeCaches();
    clearGroupProtectionCaches();
    for (const id of createdQuizIds) {
      await db.delete(systemSettings).where(eq(systemSettings.settingKey, `krish_quiz:${id}`)).catch(() => {});
      await db.delete(systemSettings).where(like(systemSettings.settingKey, `krish_quiz_attempt:${id}:%`)).catch(() => {});
    }
    await db.delete(systemSettings).where(like(systemSettings.settingKey, `krish_quiz_%:${adminUid}%`)).catch(() => {});
    await db.delete(systemSettings).where(like(systemSettings.settingKey, `krish_quiz_%:${playerUid}%`)).catch(() => {});
    await db.delete(systemSettings).where(like(systemSettings.settingKey, `krish_quiz_%:${chatId}%`)).catch(() => {});
    await db.delete(systemSettings).where(eq(systemSettings.settingKey, `group_protection_config:${chatId}`)).catch(() => {});
    await db.delete(tgScheduledTasks).where(eq(tgScheduledTasks.chatId, String(chatId))).catch(() => {});
    await db.delete(groups).where(eq(groups.id, grp.id)).catch(() => {});
  }
});

test('Level 4 (15), Social & Gaming (10), and Expansion 3 (15): Registry uniqueness, DB persistence, Sharp PNG sendPhoto + fallback, permissions & anti-abuse', async () => {
  const { BOT_COMMAND_REGISTRY, ALL_BOT_COMMAND_NAMES } = await import('../src/server/bot-registry.ts');
  const { LEVEL4_COMMAND_NAMES } = await import('../src/server/expansion-level4.ts');
  const { SOCIAL_AND_EXP3_COMMAND_NAMES } = await import('../src/server/expansion-social-and-three.ts');
  const {
    clearExpansionRuntimeCaches,
    getExpJson,
  } = await import('../src/server/expansion-store.ts');
  const {
    renderActivityCalendarCardPng,
    renderActivityHeatmapCardPng,
    renderCertificateCardPng,
    renderMemberAvatarCardPng,
    renderNetworkMapCardPng,
    renderStructuredPhotoCardPng,
    sendVerifiedPhotoCard,
  } = await import('../src/server/expansion-photo-cards.ts');
  const { handleTelegramCommandUpdate, handleTelegramCallbackQuery } = await import('../src/server/bot-commands.ts');
  const { runWithBotContext, DEFAULT_CLONE_MODULES } = await import('../src/server/bot-context.ts');
  const { db } = await import('../src/db/index.ts');
  const {
    featureRequests,
    groups,
    systemSettings,
    tgEconomyTransactions,
    tgGroupEvents,
    tgUserProfiles,
  } = await import('../src/db/schema.ts');
  const { eq, like, or } = await import('drizzle-orm');

  // 1. Registry uniqueness & 0 command collisions
  assert.equal(BOT_COMMAND_REGISTRY.length, ALL_BOT_COMMAND_NAMES.size, 'Registry must have zero duplicate command names');
  assert.equal(LEVEL4_COMMAND_NAMES.size, 45, 'Level 4 should define 45 commands');
  assert.equal(SOCIAL_AND_EXP3_COMMAND_NAMES.size, 64, 'Social & Exp 3 should define 64 commands');
  for (const c of LEVEL4_COMMAND_NAMES) {
    assert.equal(ALL_BOT_COMMAND_NAMES.has(c), true, `Missing ${c} in BOT_COMMAND_REGISTRY`);
    assert.equal(SOCIAL_AND_EXP3_COMMAND_NAMES.has(c), false, `Collision ${c} between Level4 and Social/Exp3`);
  }
  for (const c of SOCIAL_AND_EXP3_COMMAND_NAMES) {
    assert.equal(ALL_BOT_COMMAND_NAMES.has(c), true, `Missing ${c} in BOT_COMMAND_REGISTRY`);
  }

  // 2. Real Sharp PNG photo generation verification (PNG magic bytes 89 50 4E 47)
  const isPng = (b: Buffer) => b.length > 500 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  const [structPng, avatarPng, heatPng, calPng, certPng, netPng] = await Promise.all([
    renderStructuredPhotoCardPng({
      badge: 'QUIZ RESULT',
      title: 'Test Card',
      subtitle: 'Subtitle',
      metrics: [{ label: 'Score', value: '100' }],
      rows: [{ left: 'Player 1', right: '100 pts', highlight: true }],
    }),
    renderMemberAvatarCardPng({
      userName: 'KrishTest',
      userId: '991',
      frame: 'gold_halo',
      badge: 'VIP',
      title: 'Legend',
      auraHex: '#F472B6',
      level: 5,
      xp: 450,
      coins: 1200,
    }),
    renderActivityHeatmapCardPng({
      title: 'Heatmap',
      subtitle: 'UTC 30d',
      matrix: Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 2)),
      totalEvents: 336,
      peakLabel: 'Mon 14:00 UTC',
    }),
    renderActivityCalendarCardPng({
      userName: 'KrishTest',
      monthLabel: '2026-12',
      dailyCounts: [{ date: '2026-12-01', dayNum: 1, count: 12 }],
      activeDays: 1,
      totalEvents: 12,
    }),
    renderCertificateCardPng({
      recipientName: 'KrishTest',
      recipientId: '991',
      achievementTitle: 'Architect',
      metricSummary: 'Lv.5 · 450 XP',
      issuedAt: '2026-12-14',
      certSerial: 'KRISH-TEST-1',
    }),
    renderNetworkMapCardPng({
      centerTitle: 'NETWORK',
      nodes: [{ label: 'Group A', metric: '500 score' }],
      totalLinks: 1,
    }),
  ]);
  for (const [label, buf] of [
    ['structured', structPng],
    ['avatar', avatarPng],
    ['heatmap', heatPng],
    ['calendar', calPng],
    ['certificate', certPng],
    ['network', netPng],
  ] as const) {
    assert.equal(isPng(buf), true, `${label} buffer must be a valid PNG`);
  }

  // Fallback verification when Telegram token is intentionally invalid outside dryRun
  const fallbackCapture = await sendVerifiedPhotoCard({
    chatId: -100999888,
    photoBuffer: structPng,
    filename: 'fallback_test.png',
    caption: 'Test',
    fallbackHtml: '<b>Fallback HTML delivered</b>',
  });
  assert.equal(fallbackCapture.via, 'text_fallback');

  // 3. End-to-end PostgreSQL Persistence, Permissions, Anti-Abuse & Preserved Ranking
  const suffix = Date.now() % 100000;
  const chatId = -1007700000 - suffix;
  const adminUid = 8801000 + suffix;
  const memberUid = 8802000 + suffix;
  const thirdUid = 8803000 + suffix;
  let updateSeq = 920000 + suffix;

  const [grp] = await db
    .insert(groups)
    .values({
      telegramChatId: String(chatId),
      title: `Expansion E2E Group ${suffix}`,
      category: 'Tech',
      countryCode: 'IN',
      isActive: true,
      rankingEnabled: true,
      botStatus: 'administrator',
      memberCount: 42,
      allTimeScore: '250.00',
    })
    .returning();

  await db
    .insert(tgUserProfiles)
    .values([
      { telegramUserId: String(adminUid), firstName: 'ExpAdmin', username: `expadmin${suffix}`, coins: 2000, xp: 300, level: 4 },
      { telegramUserId: String(memberUid), firstName: 'ExpMember', username: `expmember${suffix}`, coins: 1500, xp: 260, level: 3 },
      { telegramUserId: String(thirdUid), firstName: 'ExpThird', username: `expthird${suffix}`, coins: 500, xp: 50, level: 1 },
    ])
    .onConflictDoNothing();

  const dryRunMessages: Array<{ chatId: number | string; text: string }> = [];

  const runCtx = async (role: 'administrator' | 'member', fn: () => Promise<void>) => {
    await runWithBotContext(
      {
        isClone: false,
        botId: null,
        telegramBotId: null,
        username: 'cchatfightbot',
        firstName: 'KRISH BOT',
        displayName: 'KRISH BOT',
        rawToken: '123456:TEST_TOKEN',
        ownerUid: null,
        ownerTelegramId: '70000001',
        cloneAdminTelegramIds: [],
        welcomeMessage: '',
        broadcastFooter: '',
        allowGroupBroadcast: true,
        allowChannelBroadcast: true,
        maintenanceEnabled: false,
        maintenanceMessage: '',
        enabledModules: DEFAULT_CLONE_MODULES,
        dryRunCapture: { messages: dryRunMessages, simulatedMemberStatus: role },
      },
      fn
    );
  };

  const sendCmd = async (uid: number, role: 'administrator' | 'member', text: string) => {
    const before = dryRunMessages.length;
    let outcome: Awaited<ReturnType<typeof handleTelegramCommandUpdate>> | undefined;
    await runCtx(role, async () => {
      outcome = await handleTelegramCommandUpdate({
        updateId: ++updateSeq,
        message: {
          message_id: updateSeq,
          date: Math.floor(Date.now() / 1000),
          chat: { id: chatId, type: 'supergroup', title: grp.title },
          from: {
            id: uid,
            is_bot: false,
            first_name: uid === adminUid ? 'ExpAdmin' : uid === memberUid ? 'ExpMember' : 'ExpThird',
            username: uid === adminUid ? `expadmin${suffix}` : uid === memberUid ? `expmember${suffix}` : `expthird${suffix}`,
          },
          text,
        } as never,
        ensureGroupRegistered: async () => grp,
      });
    });
    const slice = dryRunMessages.slice(before).map((m) => m.text);
    return {
      outcome: outcome!,
      replies: slice.join('\n'),
      photos: slice.filter((t) => t.startsWith('[PHOTO_BUFFER]')),
      docs: slice.filter((t) => t.startsWith('[DOCUMENT:')),
    };
  };

  const savedGeminiKey = process.env.GEMINI_API_KEY;
  try {
    clearExpansionRuntimeCaches();

    // Live Quiz Room + duplicate answer prevention + photo card
    const lqStart = await sendCmd(adminUid, 'administrator', '/livequiz start Space Trivia');
    assert.equal(lqStart.outcome.handled, true);
    await runCtx('member', async () => {
      const a1 = await handleTelegramCallbackQuery(++updateSeq, {
        id: `xl4_a1_${updateSeq}`,
        from: { id: memberUid, first_name: 'ExpMember' },
        message: { message_id: updateSeq, chat: { id: chatId, type: 'supergroup' } },
        data: 'xl4:qr:ans:0:1',
      });
      assert.equal(a1.reason, 'xl4_qr_recorded');
      const a2 = await handleTelegramCallbackQuery(++updateSeq, {
        id: `xl4_a2_${updateSeq}`,
        from: { id: memberUid, first_name: 'ExpMember' },
        message: { message_id: updateSeq, chat: { id: chatId, type: 'supergroup' } },
        data: 'xl4:qr:ans:0:2',
      });
      assert.equal(a2.reason, 'xl4_qr_duplicate');
    });
    const rsRes = await sendCmd(memberUid, 'member', '/roomscore');
    assert.equal(rsRes.photos.length, 1);

    // Virtual Pet + cooldown + photo card
    const petAdopt = await sendCmd(memberUid, 'member', '/mypet adopt dragon Ignis');
    assert.equal(petAdopt.photos.length, 1);
    const petFeed1 = await sendCmd(memberUid, 'member', '/petcare feed');
    assert.equal(petFeed1.outcome.handled, true);
    const petFeed2 = await sendCmd(memberUid, 'member', '/petcare feed');
    assert.equal(petFeed2.outcome.reason, 'petcare_cooldown');

    // Daily Puzzle duplicate claim lock + photo card
    const todayKey = new Date().toISOString().slice(0, 10);
    const dpShow = await sendCmd(memberUid, 'member', '/dailypuzzle');
    assert.ok(dpShow.replies.includes('Daily Puzzle'));
    // Solve dynamically using stored hint/pool answer by reading today's puzzle deterministically
    const dpNum = todayKey.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % 7;
    const answers = ['243', '37', '90', '360', '11', '64', '42'];
    const pSolve1 = await sendCmd(memberUid, 'member', `/puzzle ${answers[dpNum]}`);
    assert.equal(pSolve1.outcome.reason, 'puzzle_solved');
    const pSolve2 = await sendCmd(memberUid, 'member', `/puzzle ${answers[dpNum]}`);
    assert.equal(pSolve2.outcome.reason, 'puzzle_duplicate_blocked');
    const pTop = await sendCmd(memberUid, 'member', '/puzzletop');
    assert.equal(pTop.photos.length, 1);

    // Forecast labeled ESTIMATE + Voice Room honest capability report
    const fcRes = await sendCmd(memberUid, 'member', '/forecast');
    assert.ok(fcRes.replies.includes('ESTIMATE'));
    const vcRes = await sendCmd(adminUid, 'administrator', '/voiceroom open Community Lounge');
    assert.ok(vcRes.replies.includes('Honest Capability Notice') || vcRes.replies.includes('Audio'));

    // Knowledge Base admin gate + search + view
    const kbDenied = await sendCmd(memberUid, 'member', '/kbedit rules | Group Rules | Be kind');
    assert.equal(kbDenied.outcome.reason, 'kbedit_denied');
    const kbOk = await sendCmd(adminUid, 'administrator', '/kbedit rules | Group Rules | Be respectful to everyone');
    assert.equal(kbOk.outcome.reason, 'kb_saved');
    const kbView = await sendCmd(memberUid, 'member', '/kb rules');
    assert.ok(kbView.replies.includes('Be respectful'));

    // Support Tickets ownership & staff enforcement
    const tkNew = await sendCmd(memberUid, 'member', '/newticket Help | Need badge verification');
    const tkId = tkNew.replies.match(/#(\d+)/)?.[1];
    assert.ok(tkId, 'Ticket ID should be generated');
    const tkDenied = await sendCmd(thirdUid, 'member', `/ticket ${tkId}`);
    assert.equal(tkDenied.outcome.reason, 'ticket_access_denied');
    const tkReply = await sendCmd(adminUid, 'administrator', `/replyticket ${tkId} Verified!`);
    assert.equal(tkReply.outcome.reason, 'ticket_replied');
    const tkClose = await sendCmd(memberUid, 'member', `/closeticket ${tkId}`);
    assert.equal(tkClose.outcome.reason, 'ticket_closed_ok');

    // Photo cards for Magazine, Avatar, Calendar, Legacy Milestones, Heatmap, Wrapped, Member ID, Journey, Network Map, Health
    for (const cmd of ['/magazine', '/avatarstudio badge PRO', '/calendar', '/milestonecard', '/heatmap', '/wrappedcard', '/memberid', '/journey', '/networkmap', '/healthcenter', '/certificate']) {
      const r = await sendCmd(memberUid, 'member', cmd);
      assert.equal(r.photos.length >= 1, true, `${cmd} should deliver verified photo card`);
    }

    // Export Center + Creator Studio + Smart Notify Rate Limit
    const expDoc = await sendCmd(memberUid, 'member', '/myexport');
    assert.equal(expDoc.docs.length, 1);
    const nd1 = await sendCmd(memberUid, 'member', '/notifydigest');
    assert.equal(nd1.photos.length, 1);

    // Social Feed + Clan + Quests duplicate-claim protection + Reputation anti-self-award
    const pf = await sendCmd(memberUid, 'member', '/postfeed Hello Expansion World!');
    assert.equal(pf.outcome.reason, 'postfeed_created');
    const fc = await sendCmd(memberUid, 'member', '/feedcard');
    assert.equal(fc.photos.length, 1);

    const clCreate = await sendCmd(memberUid, 'member', `/createclan K${suffix.toString().slice(-3)} | Krish Knights`);
    assert.equal(clCreate.outcome.reason, 'clan_created');
    const clTop = await sendCmd(memberUid, 'member', '/clantop');
    assert.equal(clTop.photos.length, 1);

    const cq1 = await sendCmd(memberUid, 'member', '/claimquest q_xp_250');
    assert.equal(cq1.outcome.reason, 'claimquest_ok');
    const cq2 = await sendCmd(memberUid, 'member', '/claimquest q_xp_250');
    assert.equal(cq2.outcome.reason, 'claimquest_duplicate_blocked');

    const repSelf = await sendCmd(memberUid, 'member', `/giverep ${memberUid}`);
    assert.equal(repSelf.outcome.reason, 'giverep_self_blocked');
    const repOk = await sendCmd(memberUid, 'member', `/giverep ${thirdUid}`);
    assert.equal(repOk.outcome.reason, 'giverep_ok');
    const repCd = await sendCmd(memberUid, 'member', `/giverep ${thirdUid}`);
    assert.equal(repCd.outcome.reason, 'giverep_cooldown');

    // Community Voting duplicate lock
    const pv = await sendCmd(adminUid, 'administrator', '/pollvote Best Feature? | Photo Cards | Quests');
    const pollId = pv.replies.match(/Poll #(\d+)/)?.[1];
    assert.ok(pollId);
    const cv1 = await sendCmd(memberUid, 'member', `/castvote ${pollId} 1`);
    assert.equal(cv1.outcome.reason, 'castvote_ok');
    const cv2 = await sendCmd(memberUid, 'member', `/castvote ${pollId} 2`);
    assert.equal(cv2.outcome.reason, 'castvote_duplicate_blocked');

    // AI Assistant honest failure when unconfigured
    delete process.env.GEMINI_API_KEY;
    const aiNoKey = await sendCmd(memberUid, 'member', '/aicompanion How is my group doing?');
    assert.equal(aiNoKey.outcome.reason, 'ai_unconfigured');

    // Reward Store transactional purchase & Admin Audit permission check
    const redeemRes = await sendCmd(memberUid, 'member', '/redeemreward vip_aura');
    assert.equal(redeemRes.photos.length, 1);
    const auditDenied = await sendCmd(memberUid, 'member', '/auditcenter');
    assert.equal(auditDenied.outcome.reason, 'auditcenter_denied');
    const auditOk = await sendCmd(adminUid, 'administrator', '/auditcenter');
    assert.equal(auditOk.outcome.reason, 'auditcenter_ok');

    // Community Feedback + Preserved existing commands (/leaderboard, /ranking, /rep)
    const fbRes = await sendCmd(memberUid, 'member', `/sendfeedback Expansion test feedback ${suffix}`);
    assert.equal(fbRes.outcome.reason, 'sendfeedback_ok');
    const lbRes = await sendCmd(memberUid, 'member', '/leaderboard');
    assert.equal(lbRes.outcome.handled, true);
    const rkRes = await sendCmd(memberUid, 'member', '/ranking');
    assert.equal(rkRes.outcome.handled, true);
    const oldRep = await sendCmd(memberUid, 'member', '/rep');
    assert.equal(oldRep.outcome.handled, true);
    assert.ok(await getExpJson(`exp_vpet:${memberUid}`), 'Pet record must persist in PostgreSQL');
  } finally {
    if (savedGeminiKey !== undefined) process.env.GEMINI_API_KEY = savedGeminiKey;
    clearExpansionRuntimeCaches();
    await db.delete(systemSettings).where(
      or(
        like(systemSettings.settingKey, `exp_%:${chatId}%`),
        like(systemSettings.settingKey, `exp_%:${adminUid}%`),
        like(systemSettings.settingKey, `exp_%:${memberUid}%`),
        like(systemSettings.settingKey, `exp_%:${thirdUid}%`),
        like(systemSettings.settingKey, `exp_clan:k${suffix.toString().slice(-3)}%`),
        like(systemSettings.settingKey, `exp_ticket:%`),
        like(systemSettings.settingKey, `exp_poll:%`)
      )
    ).catch(() => {});
    await db.delete(tgGroupEvents).where(eq(tgGroupEvents.chatId, String(chatId))).catch(() => {});
    await db.delete(featureRequests).where(eq(featureRequests.submitterTelegramId, String(memberUid))).catch(() => {});
    await db.delete(tgEconomyTransactions).where(or(eq(tgEconomyTransactions.toTelegramId, String(memberUid)), eq(tgEconomyTransactions.toTelegramId, String(adminUid)))).catch(() => {});
    await db.delete(tgUserProfiles).where(or(eq(tgUserProfiles.telegramUserId, String(adminUid)), eq(tgUserProfiles.telegramUserId, String(memberUid)), eq(tgUserProfiles.telegramUserId, String(thirdUid)))).catch(() => {});
    await db.delete(groups).where(eq(groups.id, grp.id)).catch(() => {});
  }
});







