import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  DEFAULT_CLONE_MODULES,
  getActiveBotContext,
  isCloneOwnerOrCloneAdmin,
  runWithBotContext,
  type BotExecutionContext,
} from '../src/server/bot-context.ts';
import { handleTelegramCommandUpdate } from '../src/server/bot-commands.ts';
import {
  getTrustedCloneWebhookUrl,
  verifyCloneWebhookSecretHeader,
} from '../src/server/clone-runtime.ts';
import {
  computeTokenFingerprint,
  decryptBotToken,
  encryptBotToken,
  isValidTelegramTokenFormat,
} from '../src/server/multi-bot.ts';
import { getVerifiedBotInfo } from '../src/server/telegram.ts';

function makeTestCloneContext(overrides: Partial<BotExecutionContext>): BotExecutionContext {
  return {
    isClone: true,
    botId: 101,
    telegramBotId: '99100001',
    username: 'clone_alpha_bot',
    firstName: 'Clone Alpha',
    displayName: 'Clone Alpha Pro',
    rawToken: '99100001:AAFakeTestTokenForUnitIsolationCheckOnly12345',
    ownerUid: 'owner-uid-alpha',
    ownerTelegramId: '70000001',
    cloneAdminTelegramIds: ['70000002'],
    welcomeMessage: 'Custom Alpha Welcome Message',
    broadcastFooter: 'Alpha Network',
    allowGroupBroadcast: true,
    allowChannelBroadcast: true,
    maintenanceEnabled: false,
    maintenanceMessage: '',
    enabledModules: { ...DEFAULT_CLONE_MODULES },
    dryRunCapture: { messages: [] },
    ...overrides,
  };
}

test('AES-256-GCM bot token encryption, decryption, fingerprint, and format validation', () => {
  const sampleToken = '8123456789:AAExample_ValidFormat_Token1234567890';
  assert.equal(isValidTelegramTokenFormat(sampleToken), true);
  assert.equal(isValidTelegramTokenFormat('invalid-token'), false);

  const encrypted = encryptBotToken(sampleToken);
  assert.ok(encrypted.startsWith('v1:'), 'Encrypted token must use v1 format');
  assert.equal(encrypted.includes(sampleToken), false, 'Ciphertext must never contain raw token');

  const decrypted = decryptBotToken(encrypted);
  assert.equal(decrypted, sampleToken);

  const fp1 = computeTokenFingerprint(sampleToken);
  const fp2 = computeTokenFingerprint(sampleToken);
  assert.equal(fp1, fp2);
  assert.equal(fp1.length, 16);
});

test('Trusted clone webhook URL blocks preview/HTTP origins and timing-safe secret check works', () => {
  const prevPublic = process.env.PUBLIC_WEB_URL;
  const prevApp = process.env.APP_URL;

  try {
    process.env.PUBLIC_WEB_URL = 'https://ais-dev-abc123.us-west1.run.app';
    process.env.APP_URL = 'https://ais-dev-xyz789.us-west1.run.app';
    assert.equal(
      getTrustedCloneWebhookUrl(42),
      null,
      'Must never configure webhooks on private dev preview URLs'
    );

    process.env.PUBLIC_WEB_URL = 'http://insecure.example.com';
    process.env.APP_URL = '';
    assert.equal(getTrustedCloneWebhookUrl(42), null, 'Must reject non-HTTPS webhook URLs');

    process.env.PUBLIC_WEB_URL = 'https://rankpro.example.com/';
    assert.equal(
      getTrustedCloneWebhookUrl(42),
      'https://rankpro.example.com/api/telegram/clone-webhook/42'
    );
  } finally {
    if (prevPublic === undefined) delete process.env.PUBLIC_WEB_URL;
    else process.env.PUBLIC_WEB_URL = prevPublic;
    if (prevApp === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = prevApp;
  }

  const secret = 'clone_secret_token_test_123456';
  const hash = crypto.createHash('sha256').update(secret).digest('hex');
  assert.equal(verifyCloneWebhookSecretHeader(secret, hash), true);
  assert.equal(verifyCloneWebhookSecretHeader('wrong_secret', hash), false);
  assert.equal(verifyCloneWebhookSecretHeader(undefined, hash), false);
  assert.equal(verifyCloneWebhookSecretHeader(secret, null), false);
});

test('Clone owner and clone admin isolation helper', () => {
  const ctx = makeTestCloneContext({});
  assert.equal(isCloneOwnerOrCloneAdmin({ ctx, telegramUserId: '70000001', isPlatformAdmin: false }), true);
  assert.equal(isCloneOwnerOrCloneAdmin({ ctx, telegramUserId: '70000002', isPlatformAdmin: false }), true);
  assert.equal(isCloneOwnerOrCloneAdmin({ ctx, telegramUserId: '99999999', isPlatformAdmin: false }), false);
  assert.equal(isCloneOwnerOrCloneAdmin({ ctx, telegramUserId: '99999999', isPlatformAdmin: true }), true);
});

test('Central Bot Engine executes Clone A and Clone B concurrently with strict isolation', async () => {
  const ctxA = makeTestCloneContext({
    botId: 201,
    telegramBotId: '99200001',
    username: 'alpha_rank_bot',
    displayName: 'Alpha Rank Clone',
    welcomeMessage: 'Hello exclusively from Alpha!',
    ownerTelegramId: '80000001',
    dryRunCapture: { messages: [] },
  });

  const ctxB = makeTestCloneContext({
    botId: 202,
    telegramBotId: '99200002',
    username: 'beta_rank_bot',
    displayName: 'Beta Rank Clone',
    welcomeMessage: 'Hello exclusively from Beta!',
    ownerTelegramId: '80000002',
    dryRunCapture: { messages: [] },
  });

  const [resA, resB] = await Promise.all([
    runWithBotContext(ctxA, async () => {
      const me = await getVerifiedBotInfo();
      assert.equal(me?.username, 'alpha_rank_bot');
      assert.equal(getActiveBotContext()?.botId, 201);
      return handleTelegramCommandUpdate({
        updateId: -900001,
        message: {
          message_id: 1,
          date: Math.floor(Date.now() / 1000),
          text: '/start',
          chat: { id: 80000001, type: 'private' },
          from: { id: 80000001, first_name: 'AlphaOwner', is_bot: false },
        },
        ensureGroupRegistered: async () => null,
      });
    }),
    runWithBotContext(ctxB, async () => {
      const me = await getVerifiedBotInfo();
      assert.equal(me?.username, 'beta_rank_bot');
      assert.equal(getActiveBotContext()?.botId, 202);
      return handleTelegramCommandUpdate({
        updateId: -900002,
        message: {
          message_id: 2,
          date: Math.floor(Date.now() / 1000),
          text: '/start',
          chat: { id: 80000002, type: 'private' },
          from: { id: 80000002, first_name: 'BetaOwner', is_bot: false },
        },
        ensureGroupRegistered: async () => null,
      });
    }),
  ]);

  assert.equal(resA.handled, true);
  assert.equal(resB.handled, true);
  assert.ok(ctxA.dryRunCapture!.messages.some((m) => m.text.includes('Alpha Rank Clone')));
  assert.ok(ctxA.dryRunCapture!.messages.some((m) => m.text.includes('Hello exclusively from Alpha!')));
  assert.equal(
    ctxA.dryRunCapture!.messages.some((m) => m.text.includes('Beta')),
    false,
    'Clone A must never bleed Clone B branding'
  );

  assert.ok(ctxB.dryRunCapture!.messages.some((m) => m.text.includes('Beta Rank Clone')));
  assert.ok(ctxB.dryRunCapture!.messages.some((m) => m.text.includes('Hello exclusively from Beta!')));
  assert.equal(
    ctxB.dryRunCapture!.messages.some((m) => m.text.includes('Alpha')),
    false,
    'Clone B must never bleed Clone A branding'
  );
});

test('Clone group @mention routing, maintenance mode, module toggle, and broadcast authorization', async () => {
  // 1. Group @mention command routing
  const ctxA = makeTestCloneContext({
    username: 'alpha_rank_bot',
    displayName: 'Alpha Rank Clone',
    dryRunCapture: { messages: [] },
  });

  const wrongMention = await runWithBotContext(ctxA, () =>
    handleTelegramCommandUpdate({
      updateId: -900010,
      message: {
        message_id: 10,
        date: Math.floor(Date.now() / 1000),
        text: '/help@other_bot',
        chat: { id: -100123456, type: 'supergroup', title: 'Test Group' },
        from: { id: 70000099, first_name: 'Member', is_bot: false },
      },
      ensureGroupRegistered: async () => null,
    })
  );
  assert.equal(wrongMention.handled, false);
  assert.equal(wrongMention.reason, 'command_for_other_bot');

  const rightMention = await runWithBotContext(ctxA, () =>
    handleTelegramCommandUpdate({
      updateId: -900011,
      message: {
        message_id: 11,
        date: Math.floor(Date.now() / 1000),
        text: '/help@alpha_rank_bot',
        chat: { id: -100123456, type: 'supergroup', title: 'Test Group' },
        from: { id: 70000099, first_name: 'Member', is_bot: false },
      },
      ensureGroupRegistered: async () => null,
    })
  );
  assert.equal(rightMention.handled, true);

  // 2. Per-clone Maintenance Mode blocks non-owner, allows owner
  const ctxMaint = makeTestCloneContext({
    maintenanceEnabled: true,
    maintenanceMessage: 'Scheduled Alpha upgrade in progress.',
    ownerTelegramId: '70000001',
    dryRunCapture: { messages: [] },
  });

  const nonOwnerMaint = await runWithBotContext(ctxMaint, () =>
    handleTelegramCommandUpdate({
      updateId: -900012,
      message: {
        message_id: 12,
        date: Math.floor(Date.now() / 1000),
        text: '/help',
        chat: { id: 70000099, type: 'private' },
        from: { id: 70000099, first_name: 'Guest', is_bot: false },
      },
      ensureGroupRegistered: async () => null,
    })
  );
  assert.equal(nonOwnerMaint.reason, 'clone_maintenance_active');
  assert.ok(
    ctxMaint.dryRunCapture!.messages.some((m) =>
      m.text.includes('Scheduled Alpha upgrade in progress.')
    )
  );

  const ownerMaint = await runWithBotContext(ctxMaint, () =>
    handleTelegramCommandUpdate({
      updateId: -900013,
      message: {
        message_id: 13,
        date: Math.floor(Date.now() / 1000),
        text: '/help',
        chat: { id: 70000001, type: 'private' },
        from: { id: 70000001, first_name: 'Owner', is_bot: false },
      },
      ensureGroupRegistered: async () => null,
    })
  );
  assert.equal(ownerMaint.handled, true);
  assert.notEqual(ownerMaint.reason, 'clone_maintenance_active');

  // 3. Per-clone Module Toggle blocks disabled module cleanly
  const ctxNoRanking = makeTestCloneContext({
    enabledModules: { ...DEFAULT_CLONE_MODULES, ranking: false },
    dryRunCapture: { messages: [] },
  });
  const blockedRanking = await runWithBotContext(ctxNoRanking, () =>
    handleTelegramCommandUpdate({
      updateId: -900014,
      message: {
        message_id: 14,
        date: Math.floor(Date.now() / 1000),
        text: '/rank',
        chat: { id: -100123456, type: 'supergroup', title: 'Test Group' },
        from: { id: 70000001, first_name: 'Owner', is_bot: false },
      },
      ensureGroupRegistered: async () => null,
    })
  );
  assert.equal(blockedRanking.reason, 'clone_module_disabled:ranking');

  // 4. Per-clone Broadcast Permission Isolation
  const ctxBc = makeTestCloneContext({
    ownerTelegramId: '70000001',
    dryRunCapture: { messages: [] },
  });
  const unauthCast = await runWithBotContext(ctxBc, () =>
    handleTelegramCommandUpdate({
      updateId: -900015,
      message: {
        message_id: 15,
        date: Math.floor(Date.now() / 1000),
        text: '/broadcast Unauthorized test',
        chat: { id: 70000099, type: 'private' },
        from: { id: 70000099, first_name: 'RandomUser', is_bot: false },
      },
      ensureGroupRegistered: async () => null,
    })
  );
  assert.equal(unauthCast.reason, 'clone_broadcast_unauthorized');

  const ownerCast = await runWithBotContext(ctxBc, () =>
    handleTelegramCommandUpdate({
      updateId: -900016,
      message: {
        message_id: 16,
        date: Math.floor(Date.now() / 1000),
        text: '/broadcast Official Clone Update --dry-run',
        chat: { id: 70000001, type: 'private' },
        from: { id: 70000001, first_name: 'Owner', is_bot: false },
      },
      ensureGroupRegistered: async () => null,
    })
  );
  assert.equal(ownerCast.handled, true);
  assert.equal(ownerCast.reason, 'clone_broadcast_broadcast');
  assert.ok(
    ctxBc.dryRunCapture!.messages.some((m) =>
      m.text.includes('Clone Broadcast Authorization Verified')
    )
  );
});
