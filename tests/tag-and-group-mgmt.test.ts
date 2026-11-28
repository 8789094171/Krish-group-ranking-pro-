import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_BOT_COMMAND_NAMES,
  BOT_COMMAND_REGISTRY,
  PLATFORM_VERSION,
} from '../src/server/bot-registry.ts';
import { parseTelegramCommand } from '../src/server/bot-commands.ts';
import {
  TAG_COMMAND_NAMES,
  buildMentionBatches,
  buildTagRuntimeKey,
  deduplicateTagCandidates,
  formatTelegramMentionHtml,
  getTagTaskLogs,
  handleTagCommand,
  pauseTagTaskById,
  resumeTagTaskById,
  toggleMemberTagOptOut,
  updateGroupTagSettings,
} from '../src/server/tag-system.ts';
import {
  GROUP_MGMT_UPGRADE_COMMAND_NAMES,
  containsBlockedLink,
  handleGroupManagementUpgradeCommand,
  matchesFilterKeyword,
  normalizeFilterKeyword,
} from '../src/server/group-management.ts';
import { BROADCAST_COMMAND_NAMES } from '../src/server/broadcast-commands.ts';
import { runWithBotContext } from '../src/server/bot-context.ts';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { groups, tagOptOuts, tagTasks } from '../src/db/schema.ts';

test('Registry includes all 208 unique commands including Complete Tag System, Group/Admin Management, AI Chatbot, /reset & /stopcast', () => {
  assert.equal(PLATFORM_VERSION, '4.0.0');
  assert.equal(BOT_COMMAND_REGISTRY.length, 208);
  assert.equal(ALL_BOT_COMMAND_NAMES.size, 208);

  const requiredNewCommands = [
    // Complete Tag System (15 commands)
    'tagall',
    'tagadmins',
    'admintag',
    'tagowner',
    'ownertag',
    'tagonline',
    'tagpause',
    'tagresume',
    'tagstop',
    'tagcancel',
    'cancel',
    'tagstatus',
    'taghelp',
    'tagoptout',
    'tagoptin',
    // Admin Management
    'admins',
    'addadmin',
    'removeadmin',
    'promote',
    'demote',
    'adminlist',
    'adminhelp',
    // Group Management
    'welcome',
    'goodbye',
    'rules',
    'setrules',
    'lock',
    'unlock',
    'mute',
    'unmute',
    'kick',
    'ban',
    'unban',
    'warn',
    'warnings',
    'resetwarn',
    'purge',
    'pin',
    'unpin',
    'antiflood',
    'antilink',
    'filter',
    'filters',
    'report',
    'id',
    'info',
    'groupstats',
    // Broadcast
    'broadcast',
    'gcast',
    'ucast',
    'ccast',
    'acast',
    'broadcastpin',
    'stopcast',
  ];

  for (const cmd of requiredNewCommands) {
    assert.ok(ALL_BOT_COMMAND_NAMES.has(cmd), `Expected command /${cmd} to be registered`);
    const parsed = parseTelegramCommand(`/${cmd} arg1 arg2`);
    assert.ok(parsed, `Expected /${cmd} to parse`);
    assert.equal(parsed.command, cmd);
  }

  assert.ok(BROADCAST_COMMAND_NAMES.has('stopcast'));
  assert.equal(TAG_COMMAND_NAMES.size, 15);
  assert.equal(GROUP_MGMT_UPGRADE_COMMAND_NAMES.size, 15);
});

test('Tag System mention HTML escaping, deduplication, bot exclusion, batching, and per-bot runtime isolation', () => {
  // Escapes unsafe HTML characters in member names
  const escaped = formatTelegramMentionHtml({
    telegramUserId: '123456',
    firstName: '<script>Krish & Co</script>',
  });
  assert.equal(escaped, '<a href="tg://user?id=123456">&lt;script&gt;Krish &amp; Co&lt;/script&gt;</a>');

  // Deduplicates duplicate member IDs and removes bots & empty IDs
  const deduped = deduplicateTagCandidates([
    { telegramUserId: '101', username: 'alice', firstName: 'Alice', isBot: false },
    { telegramUserId: '101', username: 'alice_dup', firstName: 'Alice Duplicate', isBot: false },
    { telegramUserId: '102', username: 'bot_user', firstName: 'HelperBot', isBot: true },
    { telegramUserId: '', username: 'blank', firstName: 'Blank', isBot: false },
    { telegramUserId: '103', username: 'bob', firstName: 'Bob', isBot: false },
  ]);
  assert.deepEqual(
    deduped.map((m) => m.telegramUserId),
    ['101', '103']
  );

  // Excludes bots and respects batch size & 4096 char limit
  const members = [
    ...Array.from({ length: 12 }, (_, idx) => ({
      telegramUserId: String(1000 + idx),
      username: `member_${idx}`,
      firstName: `User ${idx}`,
      isBot: false,
    })),
    {
      telegramUserId: '999999',
      username: 'spam_bot',
      firstName: 'BotAccount',
      isBot: true,
    },
  ];

  const batches = buildMentionBatches({
    members,
    headerHtml: '<b>Announcement</b>',
    batchSize: 5,
    maxChars: 3600,
  });

  assert.equal(batches.length, 3);
  assert.equal(batches[0].count, 5);
  assert.equal(batches[1].count, 5);
  assert.equal(batches[2].count, 2);
  for (const b of batches) {
    assert.ok(b.text.length <= 4096, 'Every Telegram batch must stay under 4096 chars');
    assert.ok(!b.text.includes('BotAccount'), 'Bots must never be mentioned');
  }

  // Per-bot + per-group isolation keys never collide across clones and main bot
  const mainKey = buildTagRuntimeKey('-1001234567890', null);
  const clone1Key = buildTagRuntimeKey('-1001234567890', 7);
  const clone2Key = buildTagRuntimeKey('-1001234567890', 8);
  assert.notEqual(mainKey, clone1Key);
  assert.notEqual(clone1Key, clone2Key);
});

test('Group Management anti-link detection and keyword filter matching', () => {
  assert.equal(containsBlockedLink('Join https://t.me/spamgroup right now'), true);
  assert.equal(containsBlockedLink('Check out www.example.com/promo'), true);
  assert.equal(containsBlockedLink('Visit telegram.me/channel'), true);
  assert.equal(containsBlockedLink('Hello everyone, good morning!'), false);

  assert.equal(normalizeFilterKeyword('  "Pricing"  '), 'pricing');
  assert.equal(matchesFilterKeyword('What is the pricing for VIP?', 'pricing'), true);
  assert.equal(matchesFilterKeyword('pricing', 'pricing'), true);
  assert.equal(matchesFilterKeyword('Overpricing is bad', 'pricing'), false);
});

test('Dry-run Central Bot Engine executes /taghelp and /adminhelp cleanly inside a Clone Bot context', async () => {
  const capture = { messages: [] as Array<{ chatId: number | string; text: string }> };
  const fakeCloneCtx = {
    botId: 99,
    telegramBotId: '999888777',
    username: 'test_clone_bot',
    firstName: 'Test Clone',
    displayName: 'Test Clone',
    rawToken: 'dry-run-token',
    isClone: true,
    ownerUid: 'uid-test',
    ownerTelegramId: '111222',
    maintenanceEnabled: false,
    maintenanceMessage: '',
    enabledModules: {
      ranking: true,
      groupManagement: true,
      broadcast: true,
      music: true,
      rewards: true,
      analytics: true,
    },
    welcomeMessage: 'Welcome!',
    broadcastFooter: '',
    allowGroupBroadcast: true,
    allowChannelBroadcast: true,
    cloneAdminTelegramIds: [],
    dryRunCapture: capture,
  };

  await runWithBotContext(fakeCloneCtx, async () => {
    const tagHelpRes = await handleTagCommand({
      updateId: 900001,
      command: 'taghelp',
      args: [],
      rawArgsText: '',
      message: {
        message_id: 10,
        date: Math.floor(Date.now() / 1000),
        text: '/taghelp',
        from: { id: 111222, first_name: 'Owner' },
        chat: { id: -100111222333, type: 'supergroup', title: 'Test Group' },
      },
      ensureGroupRegistered: async () => null,
    });
    assert.equal(tagHelpRes.handled, true);
    assert.ok(capture.messages[0]?.text.includes('/tagall'));
    assert.ok(capture.messages[0]?.text.includes('/tagpause'));
    assert.ok(capture.messages[0]?.text.includes('/tagresume'));
    assert.ok(capture.messages[0]?.text.includes('Telegram Bot API does not expose live user online status'));

    const adminHelpRes = await handleGroupManagementUpgradeCommand({
      updateId: 900002,
      command: 'adminhelp',
      args: [],
      rawArgsText: '',
      message: {
        message_id: 11,
        date: Math.floor(Date.now() / 1000),
        text: '/adminhelp',
        from: { id: 111222, first_name: 'Owner' },
        chat: { id: -100111222333, type: 'supergroup', title: 'Test Group' },
      },
      ensureGroupRegistered: async () => null,
    });
    assert.equal(adminHelpRes.handled, true);
    assert.ok(capture.messages[1]?.text.includes('/promote'));
    assert.ok(capture.messages[1]?.text.includes('/antilink'));
    assert.ok(capture.messages[1]?.text.includes('/stopcast'));
  });
});

test('Member Tag Center Pause & Resume preserves cursorIndex with zero duplicate mentions, persists logs, settings & opt-out', async () => {
  const uniqueSuffix = Date.now();
  const fakeChatId = `-100999${String(uniqueSuffix).slice(-7)}`;
  let tempGroupId: number | null = null;

  try {
    const [insertedGroup] = await db
      .insert(groups)
      .values({
        telegramChatId: fakeChatId,
        title: `TagCenter Test Group ${uniqueSuffix}`,
        chatType: 'supergroup',
        memberCount: 6,
        isActive: true,
        botStatus: 'administrator',
      })
      .returning();
    tempGroupId = insertedGroup.id;

    // 1. Tag settings update & clamping
    const updatedSettings = await updateGroupTagSettings({
      groupId: tempGroupId,
      actorUid: null,
      actorEmail: 'test@example.com',
      tagCooldownSeconds: 45,
      tagBatchSize: 3,
      tagDelayMs: 500,
      tagDefaultMessage: 'Community alert!',
    });
    assert.equal(updatedSettings.tagCooldownSeconds, 45);
    assert.equal(updatedSettings.tagBatchSize, 3);
    assert.equal(updatedSettings.tagDelayMs, 500);
    assert.equal(updatedSettings.tagDefaultMessage, 'Community alert!');

    // 2. Opt-out & opt-in toggle
    await toggleMemberTagOptOut({
      groupId: tempGroupId,
      telegramUserId: '777001',
      optedOut: true,
      actorUid: 'test-uid',
    });
    let optRows = await db
      .select()
      .from(tagOptOuts)
      .where(eq(tagOptOuts.groupId, tempGroupId));
    assert.equal(optRows.length, 1);
    assert.equal(optRows[0].telegramUserId, '777001');

    await toggleMemberTagOptOut({
      groupId: tempGroupId,
      telegramUserId: '777001',
      optedOut: false,
      actorUid: 'test-uid',
    });
    optRows = await db
      .select()
      .from(tagOptOuts)
      .where(eq(tagOptOuts.groupId, tempGroupId));
    assert.equal(optRows.length, 0);

    // 3. Pause & Resume from persisted snapshot + cursorIndex (zero duplicates!)
    const snapshot = [
      { telegramUserId: '5001', username: 'u1', firstName: 'AlreadyOne' },
      { telegramUserId: '5002', username: 'u2', firstName: 'AlreadyTwo' },
      { telegramUserId: '5003', username: 'u3', firstName: 'AlreadyThree' },
      { telegramUserId: '5004', username: 'u4', firstName: 'RemainFour' },
      { telegramUserId: '5005', username: 'u5', firstName: 'RemainFive' },
      { telegramUserId: '5006', username: 'u6', firstName: 'RemainSix' },
    ];

    const [task] = await db
      .insert(tagTasks)
      .values({
        groupId: tempGroupId,
        telegramChatId: fakeChatId,
        botId: null,
        tagType: 'all',
        status: 'running',
        source: 'web',
        startedByTelegramId: '111222',
        startedByName: 'AdminTester',
        reasonMessage: 'Resume verification',
        totalTargets: 6,
        taggedCount: 3,
        skippedCount: 0,
        failedCount: 0,
        batchSize: 3,
        batchDelayMs: 500,
        cursorIndex: 3,
        targetSnapshot: snapshot,
      })
      .returning();

    const pauseRes = await pauseTagTaskById({
      taskId: task.id,
      actorUid: null,
      actorEmail: 'test@example.com',
    });
    assert.equal(pauseRes.ok, true);
    assert.equal(pauseRes.task?.status, 'paused');

    const capture = { messages: [] as Array<{ chatId: number | string; text: string }> };
    const dryRunBotCtx = {
      botId: 0,
      telegramBotId: '999888777',
      username: 'test_main_bot',
      firstName: 'Test Main',
      displayName: 'Test Main',
      rawToken: 'dry-run-token',
      isClone: false,
      ownerUid: null,
      ownerTelegramId: '111222',
      maintenanceEnabled: false,
      maintenanceMessage: '',
      enabledModules: {
        ranking: true,
        groupManagement: true,
        broadcast: true,
        music: true,
        rewards: true,
        analytics: true,
      },
      welcomeMessage: 'Welcome!',
      broadcastFooter: '',
      allowGroupBroadcast: true,
      allowChannelBroadcast: true,
      cloneAdminTelegramIds: [],
      dryRunCapture: capture,
    };

    const resumeRes = await resumeTagTaskById({
      taskId: task.id,
      actorUid: null,
      actorEmail: 'test@example.com',
      actorLabel: 'AdminTester',
      botContext: dryRunBotCtx,
    });
    assert.equal(resumeRes.ok, true);
    assert.equal(resumeRes.remainingCount, 3);

    // Wait briefly for the single remaining batch to finish in background
    for (let attempt = 0; attempt < 20; attempt++) {
      const [refreshed] = await db
        .select()
        .from(tagTasks)
        .where(eq(tagTasks.id, task.id))
        .limit(1);
      if (refreshed?.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const [finalTask] = await db
      .select()
      .from(tagTasks)
      .where(eq(tagTasks.id, task.id))
      .limit(1);
    assert.equal(finalTask?.status, 'completed');
    assert.equal(finalTask?.taggedCount, 6);
    assert.equal(finalTask?.cursorIndex, 6);
    assert.equal(finalTask?.failedCount, 0);

    // Verify ONLY members 5004, 5005, 5006 were mentioned after resume — zero duplicates of 5001..5003
    const combinedSent = capture.messages.map((m) => m.text).join('\n');
    assert.ok(combinedSent.includes('tg://user?id=5004'));
    assert.ok(combinedSent.includes('tg://user?id=5005'));
    assert.ok(combinedSent.includes('tg://user?id=5006'));
    assert.ok(!combinedSent.includes('tg://user?id=5001'), 'Must not re-tag already-mentioned member 5001');
    assert.ok(!combinedSent.includes('tg://user?id=5002'), 'Must not re-tag already-mentioned member 5002');
    assert.ok(!combinedSent.includes('tg://user?id=5003'), 'Must not re-tag already-mentioned member 5003');

    const logs = await getTagTaskLogs(task.id, 20);
    const events = new Set(logs.map((l) => l.event));
    assert.ok(events.has('paused'));
    assert.ok(events.has('resumed'));
    assert.ok(events.has('batch_sent'));
    assert.ok(events.has('completed'));
  } finally {
    if (tempGroupId !== null) {
      await db.delete(groups).where(eq(groups.id, tempGroupId));
    }
  }
});

test('AI Chatbot commands, group mention/reply detection, and /clearai work cleanly in dry-run bot context', async () => {
  const { AI_CHAT_COMMAND_NAMES, extractGroupMentionPrompt, handleAiChatCommand } = await import(
    '../src/server/ai-chatbot.ts'
  );

  for (const cmd of ['ai', 'ask', 'clearai', 'aichat', 'setpersona']) {
    assert.ok(AI_CHAT_COMMAND_NAMES.has(cmd), `Missing /${cmd} in AI_CHAT_COMMAND_NAMES`);
    assert.ok(ALL_BOT_COMMAND_NAMES.has(cmd), `Missing /${cmd} in BOT_COMMAND_REGISTRY`);
  }

  // Group mention/reply extraction
  assert.deepEqual(
    extractGroupMentionPrompt({
      text: '@cchatfightbot explain daily ranking',
      botUsername: 'cchatfightbot',
      botId: '9069450524',
    }),
    { shouldReply: true, promptText: 'explain daily ranking' }
  );

  assert.deepEqual(
    extractGroupMentionPrompt({
      text: 'normal group chatter without mentioning bot',
      botUsername: 'cchatfightbot',
      botId: '9069450524',
    }),
    { shouldReply: false, promptText: '' }
  );

  assert.deepEqual(
    extractGroupMentionPrompt({
      text: 'Thanks, tell me more!',
      botUsername: 'cchatfightbot',
      botId: '9069450524',
      replyToFromId: 9069450524,
    }),
    { shouldReply: true, promptText: 'Thanks, tell me more!' }
  );

  // Dry-run /aichat status and /clearai
  const capture = { messages: [] as Array<{ chatId: number | string; text: string }> };
  const fakeCtx = {
    botId: 0,
    telegramBotId: '9069450524',
    username: 'cchatfightbot',
    firstName: 'CHATFIGHT RANKING BOT',
    displayName: 'CHATFIGHT RANKING BOT',
    rawToken: 'dry-run-token',
    isClone: false,
    ownerUid: null,
    ownerTelegramId: '111222',
    maintenanceEnabled: false,
    maintenanceMessage: '',
    enabledModules: {
      ranking: true,
      groupManagement: true,
      broadcast: true,
      music: true,
      rewards: true,
      analytics: true,
    },
    welcomeMessage: 'Welcome!',
    broadcastFooter: '',
    allowGroupBroadcast: true,
    allowChannelBroadcast: true,
    cloneAdminTelegramIds: [],
    dryRunCapture: capture,
  };

  await runWithBotContext(fakeCtx, async () => {
    const statusRes = await handleAiChatCommand({
      updateId: 990001,
      command: 'aichat',
      args: ['status'],
      rawArgsText: 'status',
      message: {
        message_id: 1,
        date: Math.floor(Date.now() / 1000),
        text: '/aichat status',
        from: { id: 111222, first_name: 'Owner' },
        chat: { id: 111222, type: 'private' },
      },
    });
    assert.equal(statusRes.handled, true);
    assert.ok(capture.messages[0]?.text.includes('AI Chat Status'));

    const clearRes = await handleAiChatCommand({
      updateId: 990002,
      command: 'clearai',
      args: [],
      rawArgsText: '',
      message: {
        message_id: 2,
        date: Math.floor(Date.now() / 1000),
        text: '/clearai',
        from: { id: 111222, first_name: 'Owner' },
        chat: { id: 111222, type: 'private' },
      },
    });
    assert.equal(clearRes.handled, true);
    assert.ok(capture.messages[1]?.text.includes('AI Conversation'));
  });
});

test('Unlimited Member Tag System batches 1,250+ members with zero cap, zero duplicates, bot skipping, and honest /taghelp', async () => {
  // Build 1,250 unique eligible members + 25 duplicates + 15 bots
  const largeRoster = [
    ...Array.from({ length: 1250 }, (_, idx) => ({
      telegramUserId: String(100000 + idx),
      username: `member_${idx}`,
      firstName: `Member ${idx}`,
      isBot: false,
    })),
    ...Array.from({ length: 25 }, (_, idx) => ({
      telegramUserId: String(100000 + idx),
      username: `dup_${idx}`,
      firstName: `Dup ${idx}`,
      isBot: false,
    })),
    ...Array.from({ length: 15 }, (_, idx) => ({
      telegramUserId: String(900000 + idx),
      username: `helper_${idx}_bot`,
      firstName: `HelperBot ${idx}`,
      isBot: true,
    })),
  ];

  const batches = buildMentionBatches({
    members: largeRoster,
    headerHtml: '📢 <b>Group Members Announcement</b>',
    batchSize: 5,
    maxChars: 3600,
  });

  // 1,250 unique non-bot members / 5 per batch = 250 safe batches (well above old 500 cap)
  assert.equal(batches.length, 250);
  const seenAcrossAllBatches = new Set<string>();
  for (const batch of batches) {
    assert.ok(batch.text.length <= 4096, 'Each Telegram batch must stay under 4096 chars');
    assert.ok(!batch.text.includes('HelperBot'), 'Bots must never appear in tag batches');
    for (const memberId of batch.memberIds) {
      assert.ok(!seenAcrossAllBatches.has(memberId), `Duplicate mention detected for ${memberId}`);
      seenAcrossAllBatches.add(memberId);
    }
  }
  assert.equal(seenAcrossAllBatches.size, 1250);

  // Verify /taghelp surfaces all 6 requested commands + honest Bot API transparency
  const capture = { messages: [] as Array<{ chatId: number | string; text: string }> };
  await runWithBotContext(
    {
      botId: 0,
      telegramBotId: '9069450524',
      username: 'cchatfightbot',
      firstName: 'CHATFIGHT RANKING BOT',
      displayName: 'CHATFIGHT RANKING BOT',
      rawToken: 'dry-run-token',
      isClone: false,
      ownerUid: null,
      ownerTelegramId: '111222',
      maintenanceEnabled: false,
      maintenanceMessage: '',
      enabledModules: {
        ranking: true,
        groupManagement: true,
        broadcast: true,
        music: true,
        rewards: true,
        analytics: true,
      },
      welcomeMessage: 'Welcome!',
      broadcastFooter: '',
      allowGroupBroadcast: true,
      allowChannelBroadcast: true,
      cloneAdminTelegramIds: [],
      dryRunCapture: capture,
    },
    async () => {
      const res = await handleTagCommand({
        updateId: 991001,
        command: 'taghelp',
        args: [],
        rawArgsText: '',
        message: {
          message_id: 50,
          date: Math.floor(Date.now() / 1000),
          text: '/taghelp',
          from: { id: 111222, first_name: 'Owner' },
          chat: { id: -100111222333, type: 'supergroup', title: 'Large Group' },
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(res.handled, true);
      const helpText = capture.messages[0]?.text || '';
      for (const expectedCmd of ['/tagall', '/tagadmins', '/admintag', '/ownertag', '/tagstop', '/taghelp']) {
        assert.ok(helpText.includes(expectedCmd), `Expected /taghelp to document ${expectedCmd}`);
      }
      assert.ok(helpText.includes('never fake-tagged'));
    }
  );
});

test('KRISH WANNA TALK TO ME: Welcome UI in /start, /help docs, Krish wake trigger, Chat Mode lifecycle, /reset & /stop', async () => {
  const {
    KRISH_WANNA_TALK_CARD,
    parseKrishWakeTrigger,
    handleIncomingAiChatMessage,
    isKrishChatModeActive,
  } = await import('../src/server/ai-chatbot.ts');
  const { handleTelegramCommandUpdate } = await import('../src/server/bot-commands.ts');

  // 1. Verify exact requested Welcome UI card
  assert.ok(KRISH_WANNA_TALK_CARD.includes('╭━━━ ✦•··········•✦ ━━━╮'));
  assert.ok(KRISH_WANNA_TALK_CARD.includes('💬 𝑾𝒂𝒏𝒏𝒂 𝑻𝒂𝒍𝒌 𝒕𝒐 𝑴𝒆?'));
  assert.ok(KRISH_WANNA_TALK_CARD.includes('『 Krish 』'));
  assert.ok(KRISH_WANNA_TALK_CARD.includes('╰━━━ ✦•··········•✦ ━━━╯'));

  // 2. Verify "Krish" wake trigger parser (Hindi + English, exact + with question, no false matches)
  assert.deepEqual(parseKrishWakeTrigger('Krish'), { triggered: true, initialQuestion: '' });
  assert.deepEqual(parseKrishWakeTrigger('『 Krish 』'), { triggered: true, initialQuestion: '' });
  assert.deepEqual(parseKrishWakeTrigger('hey krish!'), { triggered: true, initialQuestion: '' });
  assert.deepEqual(parseKrishWakeTrigger('Krish भारत की राजधानी क्या है?'), {
    triggered: true,
    initialQuestion: 'भारत की राजधानी क्या है?',
  });
  assert.deepEqual(parseKrishWakeTrigger('Krish, explain gravity'), {
    triggered: true,
    initialQuestion: 'explain gravity',
  });
  assert.deepEqual(parseKrishWakeTrigger('Krishna is a friend'), {
    triggered: false,
    initialQuestion: '',
  });

  // 3. Dry-run full Telegram flow on Main Bot (@cchatfightbot): /start -> /help -> "Krish" -> /reset -> /stop
  const capture = { messages: [] as Array<{ chatId: number | string; text: string }> };
  const testUserId = 987654321;
  const testChatId = 987654321;

  await runWithBotContext(
    {
      botId: 0,
      telegramBotId: '9069450524',
      username: 'cchatfightbot',
      firstName: 'CHATFIGHT RANKING BOT',
      displayName: 'CHATFIGHT RANKING BOT',
      rawToken: 'dry-run-main-token',
      isClone: false,
      ownerUid: null,
      ownerTelegramId: '111222',
      maintenanceEnabled: false,
      maintenanceMessage: '',
      enabledModules: {
        ranking: true,
        groupManagement: true,
        broadcast: true,
        music: true,
        rewards: true,
        analytics: true,
      },
      welcomeMessage: 'Welcome!',
      broadcastFooter: '',
      allowGroupBroadcast: true,
      allowChannelBroadcast: true,
      cloneAdminTelegramIds: [],
      dryRunCapture: capture,
    },
    async () => {
      // /start includes exact Wanna Talk to Me card + preserves existing KRISH GROUP RANKING PRO welcome
      const startRes = await handleTelegramCommandUpdate({
        updateId: 993001,
        message: {
          message_id: 1,
          date: Math.floor(Date.now() / 1000),
          text: '/start',
          from: { id: testUserId, first_name: 'Rohan' },
          chat: { id: testChatId, type: 'private' },
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(startRes.handled, true);
      assert.ok(capture.messages[0]?.text.includes('『 Krish 』'));
      assert.ok(capture.messages[0]?.text.includes('Welcome to KRISH GROUP RANKING PRO'));

      // /help documents Krish, /reset, and /stop while preserving existing sections
      const helpRes = await handleTelegramCommandUpdate({
        updateId: 993002,
        message: {
          message_id: 2,
          date: Math.floor(Date.now() / 1000),
          text: '/help',
          from: { id: testUserId, first_name: 'Rohan' },
          chat: { id: testChatId, type: 'private' },
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(helpRes.handled, true);
      assert.ok(capture.messages[1]?.text.includes('Krish AI Chat'));
      assert.ok(capture.messages[1]?.text.includes('/reset'));
      assert.ok(capture.messages[1]?.text.includes('/stop'));

      // Typing "Krish" activates persistent AI Chat Mode
      const wakeRes = await handleIncomingAiChatMessage({
        message_id: 3,
        text: 'Krish',
        from: { id: testUserId, first_name: 'Rohan' },
        chat: { id: testChatId, type: 'private' },
      });
      assert.equal(wakeRes.handled, true);
      assert.equal(wakeRes.reason, 'krish_chat_mode_activated');
      assert.equal(await isKrishChatModeActive(null, testChatId, testUserId), true);

      // /reset clears history while keeping Chat Mode active
      const resetRes = await handleTelegramCommandUpdate({
        updateId: 993004,
        message: {
          message_id: 4,
          date: Math.floor(Date.now() / 1000),
          text: '/reset',
          from: { id: testUserId, first_name: 'Rohan' },
          chat: { id: testChatId, type: 'private' },
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(resetRes.handled, true);
      assert.equal(resetRes.reason, 'ai_memory_cleared');
      assert.equal(await isKrishChatModeActive(null, testChatId, testUserId), true);

      // /stop exits AI Chat Mode cleanly and stops plain private auto-replies until "Krish" is typed again
      const stopRes = await handleTelegramCommandUpdate({
        updateId: 993005,
        message: {
          message_id: 5,
          date: Math.floor(Date.now() / 1000),
          text: '/stop',
          from: { id: testUserId, first_name: 'Rohan' },
          chat: { id: testChatId, type: 'private' },
        },
        ensureGroupRegistered: async () => null,
      });
      assert.equal(stopRes.handled, true);
      assert.equal(stopRes.reason, 'krish_chat_mode_stopped');
      assert.equal(await isKrishChatModeActive(null, testChatId, testUserId), false);

      const ignoredAfterStop = await handleIncomingAiChatMessage({
        message_id: 6,
        text: 'hello after stop',
        from: { id: testUserId, first_name: 'Rohan' },
        chat: { id: testChatId, type: 'private' },
      });
      assert.equal(ignoredAfterStop.handled, false);
      assert.equal(ignoredAfterStop.reason, 'krish_chat_mode_stopped');
    }
  );
});




