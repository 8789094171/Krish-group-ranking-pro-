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

test('BOT_COMMAND_REGISTRY contains all 171 unique commands (142 existing + 29 Music) and parseTelegramCommand recognizes every single one', async () => {
  const {
    ALL_BOT_COMMAND_NAMES,
    ADMIN_COMMAND_NAMES,
    BOT_COMMAND_REGISTRY,
    getTelegramMenuCommandsForScope,
  } = await import('../src/server/bot-registry.ts');
  const { parseMuteDurationSeconds } = await import('../src/server/bot-extended-commands.ts');
  const { parseRelativeOrIsoSchedule } = await import('../src/server/bot-extended-broadcast.ts');

  const expectedAll171 = [
    // 1. Basic (11)
    'start', 'help', 'menu', 'profile', 'settings',
    'id', 'ping', 'status', 'support', 'contact', 'feedback',
    // 2. Ranking (21)
    'rank', 'myrank', 'top', 'top10', 'top20', 'top50', 'top100', 'leaderboard',
    'grouprank', 'points', 'score', 'rankhistory', 'dailytop', 'weeklytop',
    'monthlytop', 'countrytop', 'compare', 'refreshrank',
    'globalrank', 'groupcompare', 'memberstats',
    // 3. Group Management & Moderation (25 — /mute & /unmute are dual-mode with Voice Chat)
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
    // 11. Music System — Voice Chat (18 unique + dual-mode /mute & /unmute = 20 voice commands)
    'play', 'pause', 'resume', 'skip', 'stop', 'end', 'queue', 'nowplaying',
    'volume', 'replay', 'seek', 'shuffle', 'loop', 'clearqueue', 'remove',
    'song', 'musichelp', 'musicsettings',
    // 12. Music System — Admin (11 strictly protected admin commands)
    'musicadmin', 'musicstats', 'addsong', 'editsong', 'deletesong',
    'musiclibrary', 'musicbroadcast', 'musiclogs', 'musicusers', 'musicgroups', 'musicmaintenance',
  ];

  assert.equal(expectedAll171.length, 171);
  assert.equal(BOT_COMMAND_REGISTRY.length, 208, 'Registry must have 208 unique commands (171 legacy + 31 v4.0 Tag/Group/Admin + 6 AI Chatbot including /reset)');
  assert.equal(ALL_BOT_COMMAND_NAMES.size, 208, 'Registry must have zero duplicate commands');
  assert.equal(ADMIN_COMMAND_NAMES.size, 32, 'Registry must have exactly 32 protected admin commands');

  for (const cmd of expectedAll171) {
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

  // Admin menu must stay within Telegram's 100-command cap and contain ALL 31 admin commands
  const adminMenu = getTelegramMenuCommandsForScope('admin');
  assert.ok(adminMenu.length > 0 && adminMenu.length <= 100);
  const adminMenuNames = new Set(adminMenu.map((c) => c.command));
  for (const adminCmd of ADMIN_COMMAND_NAMES) {
    assert.equal(
      adminMenuNames.has(adminCmd),
      true,
      `Admin command /${adminCmd} missing from admin menu`
    );
  }
  assert.ok(adminMenuNames.has('leaderboard'));
  assert.ok(adminMenuNames.has('musicadmin'));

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

test('Music System parsers, magic-byte validators, SSRF checks, safe paths, and signed stream tokens work securely', async () => {
  const { parseMusicCallbackData, parseSeekToSeconds } = await import(
    '../src/server/music-commands.ts'
  );
  const {
    createSignedStreamToken,
    resolveSafeMusicAudioPath,
    validateAudioMagicBytes,
    validateAuthorizedAudioUrl,
    validateImageMagicBytes,
    verifySignedStreamToken,
  } = await import('../src/server/music-storage.ts');

  // Seek parser
  assert.equal(parseSeekToSeconds('90'), 90);
  assert.equal(parseSeekToSeconds('1:30'), 90);
  assert.equal(parseSeekToSeconds('01:02:03'), 3723);
  assert.equal(parseSeekToSeconds('-5'), null);
  assert.equal(parseSeekToSeconds('abc'), null);

  // Music inline callback parser
  assert.deepEqual(parseMusicCallbackData('music:pause:42'), {
    valid: true,
    action: 'pause',
    groupId: 42,
  });
  assert.deepEqual(parseMusicCallbackData('music:skip:7'), {
    valid: true,
    action: 'skip',
    groupId: 7,
  });
  assert.deepEqual(parseMusicCallbackData('music:invalid:42'), { valid: false });
  assert.deepEqual(parseMusicCallbackData('lb:all:10:1:'), { valid: false });

  // Audio & image magic byte checks
  const wavHeader = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'binary');
  const mp3Header = Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00\x00\x00', 'binary');
  const fakeScript = Buffer.from('<script>alert(1)</script>');
  assert.equal(validateAudioMagicBytes(wavHeader, 'audio/wav'), true);
  assert.equal(validateAudioMagicBytes(mp3Header, 'audio/mpeg'), true);
  assert.equal(validateAudioMagicBytes(fakeScript, 'audio/mpeg'), false);

  const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  assert.equal(validateImageMagicBytes(jpegHeader, 'image/jpeg'), true);
  assert.equal(validateImageMagicBytes(pngHeader, 'image/png'), true);
  assert.equal(validateImageMagicBytes(fakeScript, 'image/jpeg'), false);

  // Authorized audio URL validator (blocks SSRF / non-HTTPS)
  assert.equal(validateAuthorizedAudioUrl('https://cdn.example.com/music/track.mp3').ok, true);
  assert.equal(validateAuthorizedAudioUrl('http://cdn.example.com/music/track.mp3').ok, false);
  assert.equal(validateAuthorizedAudioUrl('https://127.0.0.1/internal.mp3').ok, false);
  assert.equal(validateAuthorizedAudioUrl('https://169.254.169.254/latest').ok, false);

  // Safe path confinement
  assert.equal(resolveSafeMusicAudioPath('../etc/passwd'), null);
  assert.equal(resolveSafeMusicAudioPath('sub/dir/file.mp3'), null);
  assert.ok(resolveSafeMusicAudioPath('550e8400-e29b-41d4-a716-446655440000.mp3'));

  // Signed stream tokens for private tracks
  const sig = createSignedStreamToken(123, 600);
  assert.equal(verifySignedStreamToken(sig, 123), true);
  assert.equal(verifySignedStreamToken(sig, 999), false);
  assert.equal(verifySignedStreamToken('tampered.token', 123), false);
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
