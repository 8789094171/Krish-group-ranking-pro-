import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  groups,
  musicGroupSettings,
  musicLogs,
  musicPlaybackHistory,
  musicQueueItems,
  musicVoiceSessions,
} from '../src/db/schema.ts';
import {
  advanceVoiceQueue,
  checkVoiceWorkerHealth,
  controlVoiceSession,
  enqueueVoiceTrack,
  fetchVoiceWorkerLogs,
  verifyMusicWorkerCallbackSecret,
} from '../src/server/music-voice-bridge.ts';

interface WorkerHarnessState {
  assistantAuthorized: boolean;
  assistantUsername: string | null;
  secret: string;
  activeChats: Map<
    string,
    { status: string; title: string; streamUrl: string; volume: number; muted: boolean; seekSeconds: number }
  >;
  receivedCalls: Array<{ method: string; path: string; body: Record<string, unknown> }>;
  recentErrors: Array<{ timestamp: string; event: string; chatId: string | null; message: string }>;
}

/**
 * Starts a real local HTTP server implementing the exact voice-worker/worker.py
 * HTTP protocol (health, secret verification, /voice/play, /voice/pause, /voice/resume,
 * /voice/stop, /voice/mute, /voice/unmute, /voice/volume, /voice/logs) to run true
 * integration tests against PostgreSQL and music-voice-bridge without faking production state.
 */
async function startLocalWorkerProtocolServer(state: WorkerHarnessState): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let parsedBody: Record<string, unknown> = {};
    if (rawBody) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid JSON' }));
        return;
      }
    }

    const sendJson = (status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    if (req.method === 'GET' && reqUrl.pathname === '/live') {
      sendJson(200, { alive: true, service: 'krish-music-worker' });
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/health') {
      const fullyConnected = state.assistantAuthorized && Boolean(state.secret);
      sendJson(200, {
        ok: fullyConnected,
        status: fullyConnected ? 'connected' : 'pending_authorization',
        engine: 'pytgcalls-ntgcalls',
        assistantAuthorized: state.assistantAuthorized,
        assistantUser: state.assistantAuthorized
          ? { id: 99001122, username: state.assistantUsername || 'krish_vc_assistant', firstName: 'Krish Assistant' }
          : null,
        credentialsConfigured: state.assistantAuthorized,
        secretConfigured: Boolean(state.secret),
        ffmpegAvailable: true,
        uptimeSeconds: 12,
        activeChats: state.activeChats.size,
        activeChatIds: Array.from(state.activeChats.keys()),
        error: fullyConnected ? null : 'Assistant authorization pending.',
        recentErrors: state.recentErrors,
      });
      return;
    }

    // All /voice/* endpoints require constant-time secret verification
    const providedSecret = String(req.headers['x-music-worker-secret'] || '');
    const expectedBuf = Buffer.from(state.secret);
    const providedBuf = Buffer.from(providedSecret);
    if (
      !providedSecret ||
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      sendJson(403, { ok: false, error: 'Unauthorized worker request.' });
      return;
    }

    state.receivedCalls.push({ method: req.method || 'GET', path: reqUrl.pathname, body: parsedBody });

    if (req.method === 'GET' && reqUrl.pathname === '/voice/logs') {
      sendJson(200, { ok: true, logs: state.recentErrors });
      return;
    }

    if (!state.assistantAuthorized) {
      sendJson(503, {
        ok: false,
        error: 'Telegram Assistant MTProto session is not authorized yet. Playback cannot start.',
      });
      return;
    }

    const chatId = String(parsedBody.telegramChatId || '');
    if (req.method === 'POST' && reqUrl.pathname === '/voice/play') {
      state.activeChats.set(chatId, {
        status: 'playing',
        title: String(parsedBody.title || ''),
        streamUrl: String(parsedBody.streamUrl || ''),
        volume: Number(parsedBody.volume || 100),
        muted: false,
        seekSeconds: Number(parsedBody.seekSeconds || 0),
      });
      sendJson(200, {
        ok: true,
        status: 'playing',
        workerSessionId: `vc-${chatId}-test`,
        volume: Number(parsedBody.volume || 100),
      });
      return;
    }

    const actionMatch = reqUrl.pathname.match(/^\/voice\/([a-z]+)$/);
    if (req.method === 'POST' && actionMatch) {
      const action = actionMatch[1];
      const existing = state.activeChats.get(chatId);
      if (action === 'pause' && existing) existing.status = 'paused';
      if (action === 'resume' && existing) existing.status = 'playing';
      if (action === 'mute' && existing) existing.muted = true;
      if (action === 'unmute' && existing) existing.muted = false;
      if (action === 'volume' && existing) existing.volume = Number(parsedBody.volume || 100);
      if (action === 'stop') state.activeChats.delete(chatId);
      sendJson(200, { ok: true, action, chatId });
      return;
    }

    sendJson(404, { ok: false, error: 'Not found' });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('Music System real integration: assistant auth gating, /play, /queue, /nowplaying, /pause, /resume, /skip, /stop, per-group isolation & cleanup', async () => {
  const prevUrl = process.env.MUSIC_WORKER_URL;
  const prevSecret = process.env.MUSIC_WORKER_SECRET;
  const testSecret = 'integration-test-worker-secret-0123456789abcdef';

  const harnessState: WorkerHarnessState = {
    assistantAuthorized: false,
    assistantUsername: 'krish_test_assistant',
    secret: testSecret,
    activeChats: new Map(),
    receivedCalls: [],
    recentErrors: [
      {
        timestamp: new Date().toISOString(),
        event: 'startup_check',
        chatId: null,
        message: 'Awaiting TG_ASSISTANT_SESSION',
      },
    ],
  };

  const workerServer = await startLocalWorkerProtocolServer(harnessState);

  // Create 2 temporary test groups in Cloud SQL and guarantee full cleanup in finally
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const [groupA] = await db
    .insert(groups)
    .values({
      telegramChatId: `-100991${suffix.slice(-7)}`,
      title: `Integration Music Group A ${suffix}`,
      memberCount: 10,
      isActive: true,
    })
    .returning();
  const [groupB] = await db
    .insert(groups)
    .values({
      telegramChatId: `-100992${suffix.slice(-7)}`,
      title: `Integration Music Group B ${suffix}`,
      memberCount: 12,
      isActive: true,
    })
    .returning();

  try {
    // 1. Unconfigured worker must NEVER report connected
    delete process.env.MUSIC_WORKER_URL;
    delete process.env.MUSIC_WORKER_SECRET;
    const unconfiguredHealth = await checkVoiceWorkerHealth();
    assert.equal(unconfiguredHealth.ready, false);
    assert.equal(unconfiguredHealth.assistantAuthorized, false);
    assert.equal(unconfiguredHealth.deploymentStates.voiceWorkerService, 'Pending');
    assert.equal(unconfiguredHealth.deploymentStates.assistantAuthorization, 'Pending');
    assert.equal(unconfiguredHealth.deploymentStates.liveVoiceStreaming, 'Pending');

    // 2. Deployed worker WITHOUT assistant authorization must report Deployed + Pending (NEVER Connected)
    process.env.MUSIC_WORKER_URL = workerServer.url;
    process.env.MUSIC_WORKER_SECRET = testSecret;
    assert.equal(verifyMusicWorkerCallbackSecret(testSecret), true);
    assert.equal(verifyMusicWorkerCallbackSecret('wrong-secret'), false);

    const pendingAuthHealth = await checkVoiceWorkerHealth();
    assert.equal(pendingAuthHealth.reachable, true);
    assert.equal(pendingAuthHealth.ready, false);
    assert.equal(pendingAuthHealth.assistantAuthorized, false);
    assert.equal(pendingAuthHealth.workerStatus, 'pending_authorization');
    assert.equal(pendingAuthHealth.deploymentStates.voiceWorkerService, 'Deployed');
    assert.equal(pendingAuthHealth.deploymentStates.assistantAuthorization, 'Pending');
    assert.equal(pendingAuthHealth.deploymentStates.liveVoiceStreaming, 'Pending');

    // Attempting /play without assistant authorization must fail honestly & leave 0 phantom queued tracks
    const blockedPlay = await enqueueVoiceTrack({
      groupId: groupA.id,
      telegramChatId: groupA.telegramChatId,
      title: 'Blocked Track',
      artist: 'Test Artist',
      sourceType: 'url',
      sourceRef: 'https://cdn.example.com/audio/blocked.mp3',
      durationSeconds: 180,
      requestedByName: 'Tester',
    });
    assert.equal(blockedPlay.ok, false);
    assert.equal(blockedPlay.workerOffline, true);
    assert.equal(blockedPlay.queueItem.status, 'failed');

    // 3. Authorize assistant -> /health now reports Connected with verified assistant username
    harnessState.assistantAuthorized = true;
    const connectedHealth = await checkVoiceWorkerHealth();
    assert.equal(connectedHealth.ready, true);
    assert.equal(connectedHealth.assistantAuthorized, true);
    assert.equal(connectedHealth.assistantUsername, 'krish_test_assistant');
    assert.equal(connectedHealth.deploymentStates.assistantAuthorization, 'Connected');
    assert.equal(connectedHealth.deploymentStates.liveVoiceStreaming, 'Connected');

    const logs = await fetchVoiceWorkerLogs();
    assert.ok(logs.length >= 1);

    // 4. /play track 1 in Group A -> live playing session
    const playA1 = await enqueueVoiceTrack({
      groupId: groupA.id,
      telegramChatId: groupA.telegramChatId,
      title: 'Track One',
      artist: 'Artist A',
      sourceType: 'url',
      sourceRef: 'https://cdn.example.com/audio/one.mp3',
      durationSeconds: 210,
      requestedByName: 'UserA',
    });
    assert.equal(playA1.ok, true);
    assert.equal(playA1.queuedOnly, false);
    assert.equal(playA1.session.status, 'playing');
    assert.equal(playA1.session.currentTitle, 'Track One');

    // 5. /play track 2 in Group A -> appended to /queue while Track One stays active
    const playA2 = await enqueueVoiceTrack({
      groupId: groupA.id,
      telegramChatId: groupA.telegramChatId,
      title: 'Track Two',
      artist: 'Artist A2',
      sourceType: 'url',
      sourceRef: 'https://cdn.example.com/audio/two.mp3',
      durationSeconds: 195,
      requestedByName: 'UserA',
    });
    assert.equal(playA2.ok, true);
    assert.equal(playA2.queuedOnly, true);
    assert.equal(playA2.queueItem.status, 'queued');

    // 6. Per-group isolation: /play in Group B runs independently alongside Group A
    const playB1 = await enqueueVoiceTrack({
      groupId: groupB.id,
      telegramChatId: groupB.telegramChatId,
      title: 'Group B Exclusive',
      artist: 'Artist B',
      sourceType: 'url',
      sourceRef: 'https://cdn.example.com/audio/group-b.mp3',
      durationSeconds: 160,
      requestedByName: 'UserB',
    });
    assert.equal(playB1.ok, true);
    assert.equal(playB1.session.status, 'playing');
    assert.equal(harnessState.activeChats.size, 2);

    // 7. /pause & /resume in Group A do NOT affect Group B
    const pausedA = await controlVoiceSession({
      groupId: groupA.id,
      telegramChatId: groupA.telegramChatId,
      action: 'pause',
    });
    assert.equal(pausedA.ok, true);
    assert.equal(pausedA.session.status, 'paused');
    assert.equal(harnessState.activeChats.get(groupA.telegramChatId)?.status, 'paused');
    assert.equal(harnessState.activeChats.get(groupB.telegramChatId)?.status, 'playing');

    const resumedA = await controlVoiceSession({
      groupId: groupA.id,
      telegramChatId: groupA.telegramChatId,
      action: 'resume',
    });
    assert.equal(resumedA.ok, true);
    assert.equal(resumedA.session.status, 'playing');

    // 8. /skip in Group A advances cleanly to Track Two (verifies /nowplaying & /queue progression)
    const skippedA = await advanceVoiceQueue({
      groupId: groupA.id,
      telegramChatId: groupA.telegramChatId,
      reason: 'skip',
    });
    assert.equal(skippedA.ok, true);
    assert.equal(skippedA.nextTrackTitle, 'Track Two');
    assert.equal(skippedA.session.currentTitle, 'Track Two');
    assert.equal(skippedA.session.status, 'playing');

    // 9. /stop in Group A leaves only Group A's call; Group B keeps playing!
    const stoppedA = await controlVoiceSession({
      groupId: groupA.id,
      telegramChatId: groupA.telegramChatId,
      action: 'stop',
    });
    assert.equal(stoppedA.ok, true);
    assert.equal(stoppedA.session.status, 'idle');
    assert.equal(stoppedA.session.currentTitle, null);
    assert.equal(harnessState.activeChats.has(groupA.telegramChatId), false);
    assert.equal(harnessState.activeChats.has(groupB.telegramChatId), true);

    // 10. Natural track_ended callback in Group B with empty queue stops Group B cleanly
    const endedB = await advanceVoiceQueue({
      groupId: groupB.id,
      telegramChatId: groupB.telegramChatId,
      reason: 'track_ended',
    });
    assert.equal(endedB.ok, true);
    assert.equal(endedB.ended, true);
    assert.equal(endedB.session.status, 'idle');
    assert.equal(harnessState.activeChats.size, 0);
  } finally {
    // Clean up temporary integration test rows so production database remains spotless
    await db.delete(musicLogs).where(eq(musicLogs.groupId, groupA.id));
    await db.delete(musicLogs).where(eq(musicLogs.groupId, groupB.id));
    await db.delete(musicPlaybackHistory).where(eq(musicPlaybackHistory.groupId, groupA.id));
    await db.delete(musicPlaybackHistory).where(eq(musicPlaybackHistory.groupId, groupB.id));
    await db.delete(musicQueueItems).where(eq(musicQueueItems.groupId, groupA.id));
    await db.delete(musicQueueItems).where(eq(musicQueueItems.groupId, groupB.id));
    await db.delete(musicVoiceSessions).where(eq(musicVoiceSessions.groupId, groupA.id));
    await db.delete(musicVoiceSessions).where(eq(musicVoiceSessions.groupId, groupB.id));
    await db.delete(musicGroupSettings).where(eq(musicGroupSettings.groupId, groupA.id));
    await db.delete(musicGroupSettings).where(eq(musicGroupSettings.groupId, groupB.id));
    await db.delete(groups).where(eq(groups.id, groupA.id));
    await db.delete(groups).where(eq(groups.id, groupB.id));

    await workerServer.close();
    if (prevUrl === undefined) delete process.env.MUSIC_WORKER_URL;
    else process.env.MUSIC_WORKER_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.MUSIC_WORKER_SECRET;
    else process.env.MUSIC_WORKER_SECRET = prevSecret;
  }
});
