import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  groupMembers,
  groups,
  groupSettings,
  tagOptOuts,
  tagTaskLogs,
  tagTasks,
} from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { getActiveBotContext, runWithBotContext } from './bot-context.ts';
import { escapeHtml } from './bot-leaderboard.ts';
import { isAuthorizedTelegramAdmin } from './broadcast.ts';
import type { BroadcastCommandMessage } from './broadcast-commands.ts';
import { getOrCreateGroupSettings } from './platform.ts';
import {
  getTelegramChatAdministrators,
  isTelegramChatAdministrator,
  sendTelegramMessage,
} from './telegram.ts';

export const TAG_COMMAND_NAMES = new Set([
  'tagall',
  'tagadmins',
  'admintag',
  'tagowner',
  'ownertag',
  'tagonline',
  'tagstop',
  'tagpause',
  'tagresume',
  'tagcancel',
  'cancel',
  'tagstatus',
  'taghelp',
  'tagoptout',
  'tagoptin',
]);

export type TagType = 'all' | 'admins' | 'owner' | 'online';

export interface TagCandidate {
  telegramUserId: string;
  username: string | null;
  firstName: string;
  isBot?: boolean;
  isAdmin?: boolean;
  status?: string;
}

export interface TagSnapshotItem {
  telegramUserId: string;
  username: string | null;
  firstName: string;
}

interface ActiveTagRuntime {
  taskId: number;
  groupId: number;
  chatId: string;
  botId: number | null;
  startedByTelegramId: string;
  aborted: boolean;
  paused: boolean;
  stopReason: 'stopped' | 'cancelled' | null;
}

// Per-(bot, chat) isolation map preventing concurrent tag tasks and enabling instant pause/stop/cancel
const activeTagRuntimes = new Map<string, ActiveTagRuntime>();

export function buildTagRuntimeKey(chatId: string | number, botId: number | null): string {
  return `${botId ?? 'main'}:${String(chatId)}`;
}

export function getActiveTagRuntime(
  chatId: string | number,
  botId: number | null
): ActiveTagRuntime | null {
  return activeTagRuntimes.get(buildTagRuntimeKey(chatId, botId)) ?? null;
}

export function deduplicateTagCandidates(members: TagCandidate[]): TagCandidate[] {
  const seen = new Set<string>();
  const unique: TagCandidate[] = [];
  for (const m of members) {
    const id = String(m.telegramUserId || '').trim();
    if (!id || m.isBot || seen.has(id)) continue;
    seen.add(id);
    unique.push(m);
  }
  return unique;
}

export function formatTelegramMentionHtml(user: {
  telegramUserId: string;
  username?: string | null;
  firstName?: string | null;
}): string {
  const safeId = String(user.telegramUserId).replace(/[^\d]/g, '');
  const rawLabel = (user.firstName || user.username || 'Member').trim().slice(0, 32) || 'Member';
  const safeLabel = escapeHtml(rawLabel);
  if (!safeId) {
    return user.username ? `@${escapeHtml(user.username)}` : safeLabel;
  }
  return `<a href="tg://user?id=${safeId}">${safeLabel}</a>`;
}

export function buildMentionBatches(params: {
  members: TagCandidate[];
  headerHtml: string;
  batchSize?: number;
  maxChars?: number;
}): Array<{ text: string; count: number; memberIds: string[] }> {
  const safeBatchSize = Math.max(1, Math.min(10, params.batchSize ?? 5));
  const safeMaxChars = Math.max(500, Math.min(3900, params.maxChars ?? 3600));
  const batches: Array<{ text: string; count: number; memberIds: string[] }> = [];

  let currentMentions: string[] = [];
  let currentIds: string[] = [];

  const flush = () => {
    if (currentMentions.length === 0) return;
    const body = currentMentions.join(' · ');
    const text = params.headerHtml ? `${params.headerHtml}\n\n${body}` : body;
    batches.push({
      text: text.slice(0, 4090),
      count: currentMentions.length,
      memberIds: [...currentIds],
    });
    currentMentions = [];
    currentIds = [];
  };

  const uniqueMembers = deduplicateTagCandidates(params.members);

  for (const m of uniqueMembers) {
    if (m.isBot) continue;
    const mention = formatTelegramMentionHtml(m);
    const projectedBody = [...currentMentions, mention].join(' · ');
    const projectedLength =
      (params.headerHtml ? params.headerHtml.length + 2 : 0) + projectedBody.length;

    if (
      currentMentions.length >= safeBatchSize ||
      (currentMentions.length > 0 && projectedLength > safeMaxChars)
    ) {
      flush();
    }
    currentMentions.push(mention);
    currentIds.push(m.telegramUserId);
  }

  flush();
  return batches;
}

export function buildTagHeaderHtml(params: {
  tagType: TagType;
  reasonMessage: string;
  honestyNote?: string;
}): string {
  const titleLabel =
    params.tagType === 'admins'
      ? 'Group Administrators Alert'
      : params.tagType === 'owner'
        ? 'Group Owner Alert'
        : params.tagType === 'online'
          ? 'Recently Active Members Alert'
          : 'Group Members Announcement';

  return [
    `📢 <b>${titleLabel}</b>`,
    params.reasonMessage ? escapeHtml(params.reasonMessage) : '',
    params.honestyNote ? params.honestyNote.trim() : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function writeTagTaskLog(params: {
  taskId: number;
  groupId: number;
  level?: 'info' | 'warn' | 'error';
  event: string;
  message: string;
  details?: Record<string, unknown> | null;
}): Promise<void> {
  try {
    await db.insert(tagTaskLogs).values({
      taskId: params.taskId,
      groupId: params.groupId,
      level: params.level ?? 'info',
      event: params.event,
      message: params.message.slice(0, 1000),
      details: params.details ?? null,
    });
  } catch (err) {
    console.warn('[TagSystem] Failed to write tag_task_logs entry:', err);
  }
}

export async function recordObservedGroupMember(params: {
  groupId: number;
  telegramChatId: string;
  user: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  status?: string;
  isAdmin?: boolean;
  incrementMessages?: boolean;
}): Promise<void> {
  if (!params.user || !params.user.id) return;
  try {
    const now = new Date();
    const userIdStr = String(params.user.id);
    const status = params.status || 'member';
    const isAdmin =
      typeof params.isAdmin === 'boolean'
        ? params.isAdmin
        : status === 'creator' || status === 'administrator';

    await db
      .insert(groupMembers)
      .values({
        groupId: params.groupId,
        telegramChatId: params.telegramChatId,
        telegramUserId: userIdStr,
        username: params.user.username || null,
        firstName: (params.user.first_name || params.user.username || 'Member').slice(0, 120),
        lastName: params.user.last_name ? params.user.last_name.slice(0, 120) : null,
        isBot: Boolean(params.user.is_bot),
        isAdmin,
        status,
        messageCount: params.incrementMessages ? 1 : 0,
        lastSeenAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [groupMembers.groupId, groupMembers.telegramUserId],
        set: {
          username: params.user.username ?? sql`${groupMembers.username}`,
          firstName: params.user.first_name
            ? params.user.first_name.slice(0, 120)
            : sql`${groupMembers.firstName}`,
          lastName: params.user.last_name
            ? params.user.last_name.slice(0, 120)
            : sql`${groupMembers.lastName}`,
          isBot: Boolean(params.user.is_bot),
          ...(typeof params.isAdmin === 'boolean' || params.status
            ? { isAdmin, status }
            : {}),
          ...(params.incrementMessages
            ? { messageCount: sql`${groupMembers.messageCount} + 1` }
            : {}),
          lastSeenAt: now,
          updatedAt: now,
        },
      });
  } catch (err) {
    console.warn(
      '[TagSystem] Failed to record observed group member:',
      err instanceof Error ? err.message : err
    );
  }
}

export async function syncLiveAdminsIntoGroupMembers(groupId: number, chatId: string) {
  const res = await getTelegramChatAdministrators(chatId);
  if (!res.ok) return res;

  for (const admin of res.admins) {
    await recordObservedGroupMember({
      groupId,
      telegramChatId: chatId,
      user: admin.user,
      status: admin.status,
      isAdmin: true,
      incrementMessages: false,
    });
  }
  return res;
}

export async function pauseActiveTagTaskForChat(params: {
  chatId: string | number;
  botId: number | null;
  actorLabel?: string;
}): Promise<{
  paused: boolean;
  taskId?: number;
  taggedCount?: number;
  totalTargets?: number;
  remainingCount?: number;
}> {
  const key = buildTagRuntimeKey(params.chatId, params.botId);
  const runtime = activeTagRuntimes.get(key);
  if (runtime) {
    runtime.paused = true;
  }

  const runningRows = await db
    .select()
    .from(tagTasks)
    .where(
      and(
        eq(tagTasks.telegramChatId, String(params.chatId)),
        eq(tagTasks.status, 'running'),
        params.botId === null ? sql`${tagTasks.botId} IS NULL` : eq(tagTasks.botId, params.botId)
      )
    )
    .orderBy(desc(tagTasks.startedAt))
    .limit(1);

  if (runningRows.length === 0 && !runtime) {
    return { paused: false };
  }

  const primary = runningRows[0];
  const taskId = primary?.id ?? runtime!.taskId;
  const now = new Date();

  await db
    .update(tagTasks)
    .set({
      status: 'paused',
      pausedAt: now,
      updatedAt: now,
    })
    .where(eq(tagTasks.id, taskId));

  activeTagRuntimes.delete(key);

  if (primary) {
    await writeTagTaskLog({
      taskId: primary.id,
      groupId: primary.groupId,
      level: 'warn',
      event: 'paused',
      message: `Tag task #${primary.id} paused by ${params.actorLabel || 'admin'} at ${primary.cursorIndex}/${primary.totalTargets}.`,
      details: { cursorIndex: primary.cursorIndex, taggedCount: primary.taggedCount },
    });
  }

  return {
    paused: true,
    taskId,
    taggedCount: primary?.taggedCount ?? 0,
    totalTargets: primary?.totalTargets ?? 0,
    remainingCount: Math.max(0, (primary?.totalTargets ?? 0) - (primary?.cursorIndex ?? 0)),
  };
}

export async function pauseTagTaskById(params: {
  taskId: number;
  actorUid?: string | null;
  actorEmail?: string | null;
}): Promise<{ ok: boolean; error?: string; task?: typeof tagTasks.$inferSelect }> {
  const rows = await db.select().from(tagTasks).where(eq(tagTasks.id, params.taskId)).limit(1);
  if (rows.length === 0) {
    return { ok: false, error: 'Tag task not found.' };
  }
  const task = rows[0];
  if (task.status !== 'running') {
    return { ok: false, error: `Tag task #${task.id} cannot be paused because it is ${task.status}.`, task };
  }

  const key = buildTagRuntimeKey(task.telegramChatId, task.botId ?? null);
  const runtime = activeTagRuntimes.get(key);
  if (runtime && runtime.taskId === task.id) {
    runtime.paused = true;
  }

  const now = new Date();
  const [updated] = await db
    .update(tagTasks)
    .set({
      status: 'paused',
      pausedAt: now,
      updatedAt: now,
    })
    .where(eq(tagTasks.id, task.id))
    .returning();

  activeTagRuntimes.delete(key);

  await writeTagTaskLog({
    taskId: task.id,
    groupId: task.groupId,
    level: 'warn',
    event: 'paused',
    message: `Tag task paused from Member Tag Center by ${params.actorEmail || params.actorUid || 'admin'} at cursor ${updated.cursorIndex}/${updated.totalTargets}.`,
  });

  await writeAuditLog({
    actorUid: params.actorUid ?? null,
    actorEmail: params.actorEmail ?? null,
    action: 'tag_center_pause_task',
    targetType: 'tag_task',
    targetId: String(task.id),
    status: 'success',
    details: { groupId: task.groupId, cursorIndex: updated.cursorIndex },
  });

  return { ok: true, task: updated };
}

export async function resumeTagTaskById(params: {
  taskId: number;
  actorUid?: string | null;
  actorEmail?: string | null;
  actorLabel?: string;
  botContext?: ReturnType<typeof getActiveBotContext>;
}): Promise<{
  ok: boolean;
  error?: string;
  completedImmediately?: boolean;
  remainingCount?: number;
  task?: typeof tagTasks.$inferSelect;
}> {
  const rows = await db.select().from(tagTasks).where(eq(tagTasks.id, params.taskId)).limit(1);
  if (rows.length === 0) {
    return { ok: false, error: 'Tag task not found.' };
  }
  const task = rows[0];
  if (task.status !== 'paused') {
    return { ok: false, error: `Tag task #${task.id} is ${task.status}, not paused.`, task };
  }

  const botId = task.botId ?? null;
  const runtimeKey = buildTagRuntimeKey(task.telegramChatId, botId);

  // Prevent overlapping running jobs in the same group
  const existingRunning = await db
    .select({ id: tagTasks.id })
    .from(tagTasks)
    .where(
      and(
        eq(tagTasks.groupId, task.groupId),
        eq(tagTasks.status, 'running'),
        botId === null ? sql`${tagTasks.botId} IS NULL` : eq(tagTasks.botId, botId)
      )
    )
    .limit(1);

  if (existingRunning.length > 0 || activeTagRuntimes.has(runtimeKey)) {
    return {
      ok: false,
      error: `Another tag task (#${existingRunning[0]?.id ?? activeTagRuntimes.get(runtimeKey)?.taskId}) is already running in this group.`,
    };
  }

  const snapshot = Array.isArray(task.targetSnapshot) ? task.targetSnapshot : [];
  const startCursor = Math.max(0, task.cursorIndex ?? task.taggedCount ?? 0);
  const remaining = snapshot.slice(startCursor);

  if (remaining.length === 0) {
    const now = new Date();
    const [completed] = await db
      .update(tagTasks)
      .set({
        status: 'completed',
        pausedAt: null,
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(tagTasks.id, task.id))
      .returning();

    await writeTagTaskLog({
      taskId: task.id,
      groupId: task.groupId,
      level: 'info',
      event: 'completed',
      message: 'No remaining targets left when resumed; task marked completed.',
    });

    return { ok: true, completedImmediately: true, remainingCount: 0, task: completed };
  }

  const headerHtml = buildTagHeaderHtml({
    tagType: (task.tagType as TagType) || 'all',
    reasonMessage: task.reasonMessage || '',
  });
  const batches = buildMentionBatches({
    members: remaining,
    headerHtml,
    batchSize: task.batchSize || 5,
    maxChars: 3600,
  });

  const now = new Date();
  const [resumed] = await db
    .update(tagTasks)
    .set({
      status: 'running',
      pausedAt: null,
      updatedAt: now,
    })
    .where(eq(tagTasks.id, task.id))
    .returning();

  activeTagRuntimes.set(runtimeKey, {
    taskId: task.id,
    groupId: task.groupId,
    chatId: task.telegramChatId,
    botId,
    startedByTelegramId: task.startedByTelegramId,
    aborted: false,
    paused: false,
    stopReason: null,
  });

  await writeTagTaskLog({
    taskId: task.id,
    groupId: task.groupId,
    level: 'info',
    event: 'resumed',
    message: `Tag task #${task.id} resumed by ${params.actorLabel || params.actorEmail || 'admin'} with ${remaining.length} remaining member(s) from cursor ${startCursor}.`,
    details: { startCursor, remainingCount: remaining.length, batches: batches.length },
  });

  await writeAuditLog({
    actorUid: params.actorUid ?? null,
    actorEmail: params.actorEmail ?? null,
    action: 'tag_center_resume_task',
    targetType: 'tag_task',
    targetId: String(task.id),
    status: 'success',
    details: { groupId: task.groupId, startCursor, remainingCount: remaining.length },
  });

  void executeTagBatchesBackground({
    taskId: task.id,
    groupId: task.groupId,
    runtimeKey,
    chatId: task.telegramChatId,
    batches,
    initialTaggedCount: task.taggedCount,
    initialFailedCount: task.failedCount,
    initialCursorIndex: startCursor,
    totalTargets: task.totalTargets,
    batchDelayMs: task.batchDelayMs || 1500,
    tagType: (task.tagType as TagType) || 'all',
    botContext: params.botContext ?? getActiveBotContext(),
  });

  return { ok: true, remainingCount: remaining.length, task: resumed };
}

export async function resumeActiveTagTaskForChat(params: {
  chatId: string | number;
  botId: number | null;
  actorLabel?: string;
  botContext?: ReturnType<typeof getActiveBotContext>;
}): Promise<{
  resumed: boolean;
  error?: string;
  taskId?: number;
  remainingCount?: number;
  completedImmediately?: boolean;
}> {
  const pausedRows = await db
    .select()
    .from(tagTasks)
    .where(
      and(
        eq(tagTasks.telegramChatId, String(params.chatId)),
        eq(tagTasks.status, 'paused'),
        params.botId === null ? sql`${tagTasks.botId} IS NULL` : eq(tagTasks.botId, params.botId)
      )
    )
    .orderBy(desc(tagTasks.startedAt))
    .limit(1);

  if (pausedRows.length === 0) {
    return { resumed: false, error: 'There is no paused tag task in this group.' };
  }

  const res = await resumeTagTaskById({
    taskId: pausedRows[0].id,
    actorLabel: params.actorLabel,
    botContext: params.botContext,
  });

  if (!res.ok) {
    return { resumed: false, error: res.error };
  }

  return {
    resumed: true,
    taskId: pausedRows[0].id,
    remainingCount: res.remainingCount,
    completedImmediately: res.completedImmediately,
  };
}

export async function stopActiveTagTaskForChat(params: {
  chatId: string | number;
  botId: number | null;
  stopStatus: 'stopped' | 'cancelled';
  actorLabel?: string;
}): Promise<{ stopped: boolean; taskId?: number; taggedCount?: number; totalTargets?: number }> {
  const key = buildTagRuntimeKey(params.chatId, params.botId);
  const runtime = activeTagRuntimes.get(key);
  if (runtime) {
    runtime.aborted = true;
    runtime.stopReason = params.stopStatus;
  }

  // Stop or cancel both running and paused tasks for this chat & bot
  const activeRows = await db
    .select()
    .from(tagTasks)
    .where(
      and(
        eq(tagTasks.telegramChatId, String(params.chatId)),
        inArray(tagTasks.status, ['running', 'paused']),
        params.botId === null ? sql`${tagTasks.botId} IS NULL` : eq(tagTasks.botId, params.botId)
      )
    )
    .orderBy(desc(tagTasks.startedAt))
    .limit(5);

  if (activeRows.length === 0 && !runtime) {
    return { stopped: false };
  }

  const now = new Date();
  const targetIds = activeRows.map((r) => r.id);
  if (runtime && !targetIds.includes(runtime.taskId)) {
    targetIds.push(runtime.taskId);
  }

  if (targetIds.length > 0) {
    await db
      .update(tagTasks)
      .set({
        status: params.stopStatus,
        pausedAt: null,
        completedAt: now,
        updatedAt: now,
      })
      .where(inArray(tagTasks.id, targetIds));
  }

  activeTagRuntimes.delete(key);

  const primary = activeRows[0];
  if (primary) {
    await writeTagTaskLog({
      taskId: primary.id,
      groupId: primary.groupId,
      level: 'warn',
      event: params.stopStatus,
      message: `Tag task #${primary.id} ${params.stopStatus} by ${params.actorLabel || 'admin'} (${primary.taggedCount}/${primary.totalTargets} sent).`,
    });
  }

  await writeAuditLog({
    action: `tag_task_${params.stopStatus}`,
    targetType: 'group',
    targetId: primary ? String(primary.groupId) : String(params.chatId),
    status: 'success',
    details: {
      taskIds: targetIds,
      actor: params.actorLabel || 'admin',
      botId: params.botId,
    },
  });

  return {
    stopped: true,
    taskId: primary?.id ?? runtime?.taskId,
    taggedCount: primary?.taggedCount ?? 0,
    totalTargets: primary?.totalTargets ?? 0,
  };
}

export async function stopTagTaskById(params: {
  taskId: number;
  stopStatus?: 'stopped' | 'cancelled';
  actorUid?: string | null;
  actorEmail?: string | null;
}): Promise<{ ok: boolean; error?: string; task?: typeof tagTasks.$inferSelect }> {
  const finalStopStatus = params.stopStatus ?? 'stopped';
  const rows = await db.select().from(tagTasks).where(eq(tagTasks.id, params.taskId)).limit(1);
  if (rows.length === 0) {
    return { ok: false, error: 'Tag task not found.' };
  }
  const task = rows[0];
  if (task.status !== 'running' && task.status !== 'paused') {
    return { ok: false, error: `Tag task #${task.id} is already ${task.status}.`, task };
  }

  const key = buildTagRuntimeKey(task.telegramChatId, task.botId ?? null);
  const runtime = activeTagRuntimes.get(key);
  if (runtime && runtime.taskId === task.id) {
    runtime.aborted = true;
    runtime.stopReason = finalStopStatus;
  }

  const now = new Date();
  const [updated] = await db
    .update(tagTasks)
    .set({
      status: finalStopStatus,
      pausedAt: null,
      completedAt: now,
      updatedAt: now,
    })
    .where(eq(tagTasks.id, task.id))
    .returning();

  activeTagRuntimes.delete(key);

  await writeTagTaskLog({
    taskId: task.id,
    groupId: task.groupId,
    level: 'warn',
    event: finalStopStatus,
    message: `Tag task #${task.id} ${finalStopStatus} from web control by ${params.actorEmail || params.actorUid || 'admin'}.`,
  });

  await writeAuditLog({
    actorUid: params.actorUid ?? null,
    actorEmail: params.actorEmail ?? null,
    action:
      finalStopStatus === 'cancelled'
        ? 'tag_center_cancel_task'
        : 'dashboard_stop_tag_task',
    targetType: 'tag_task',
    targetId: String(task.id),
    status: 'success',
    details: {
      groupId: task.groupId,
      telegramChatId: task.telegramChatId,
      tagType: task.tagType,
      stopStatus: finalStopStatus,
    },
  });

  return { ok: true, task: updated };
}

export async function cancelTagTaskById(params: {
  taskId: number;
  actorUid?: string | null;
  actorEmail?: string | null;
}) {
  return stopTagTaskById({ ...params, stopStatus: 'cancelled' });
}

export async function listTagTasksForDashboard(limit = 20) {
  const safeLimit = Math.max(1, Math.min(50, limit));
  const rows = await db
    .select({
      id: tagTasks.id,
      groupId: tagTasks.groupId,
      groupTitle: groups.title,
      telegramChatId: tagTasks.telegramChatId,
      botId: tagTasks.botId,
      tagType: tagTasks.tagType,
      status: tagTasks.status,
      source: tagTasks.source,
      startedByTelegramId: tagTasks.startedByTelegramId,
      startedByName: tagTasks.startedByName,
      reasonMessage: tagTasks.reasonMessage,
      totalTargets: tagTasks.totalTargets,
      taggedCount: tagTasks.taggedCount,
      skippedCount: tagTasks.skippedCount,
      failedCount: tagTasks.failedCount,
      cursorIndex: tagTasks.cursorIndex,
      batchSize: tagTasks.batchSize,
      batchDelayMs: tagTasks.batchDelayMs,
      lastError: tagTasks.lastError,
      startedAt: tagTasks.startedAt,
      pausedAt: tagTasks.pausedAt,
      completedAt: tagTasks.completedAt,
    })
    .from(tagTasks)
    .leftJoin(groups, eq(tagTasks.groupId, groups.id))
    .orderBy(desc(tagTasks.startedAt))
    .limit(safeLimit);

  const activeCount = rows.filter((r) => r.status === 'running' || r.status === 'paused').length;
  return { activeCount, items: rows };
}

export interface TagTaskStatusSummary {
  task: typeof tagTasks.$inferSelect | null;
  requestedTaskId: number | null;
  totalMembers: number;
  completedCount: number;
  failedCount: number;
  skippedCount: number;
  processedCount: number;
  remainingCount: number;
  progressPercent: number;
  trackedMembersCount: number;
  eligibleMembersCount: number;
  optedOutCount: number;
  isLiveInMemory: boolean;
}

function buildTagProgressBar(percent: number, width = 10): string {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round((clamped / 100) * width);
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}`;
}

export async function getTagTaskStatusForGroup(params: {
  groupId: number;
  chatId: string | number;
  botId: number | null;
  taskId?: number | null;
}): Promise<TagTaskStatusSummary> {
  const botCondition =
    params.botId === null ? sql`${tagTasks.botId} IS NULL` : eq(tagTasks.botId, params.botId);

  let task: typeof tagTasks.$inferSelect | null = null;

  if (params.taskId && Number.isInteger(params.taskId) && params.taskId > 0) {
    const [found] = await db
      .select()
      .from(tagTasks)
      .where(and(eq(tagTasks.id, params.taskId), eq(tagTasks.groupId, params.groupId), botCondition))
      .limit(1);
    task = found ?? null;
  } else {
    // Prioritize an active (running or paused) task for this group/bot before falling back to latest completed/stopped
    const [activeTask] = await db
      .select()
      .from(tagTasks)
      .where(
        and(
          eq(tagTasks.groupId, params.groupId),
          inArray(tagTasks.status, ['running', 'paused']),
          botCondition
        )
      )
      .orderBy(desc(tagTasks.startedAt))
      .limit(1);

    if (activeTask) {
      task = activeTask;
    } else {
      const [latestTask] = await db
        .select()
        .from(tagTasks)
        .where(and(eq(tagTasks.groupId, params.groupId), botCondition))
        .orderBy(desc(tagTasks.startedAt))
        .limit(1);
      task = latestTask ?? null;
    }
  }

  const runtimeKey = buildTagRuntimeKey(params.chatId, params.botId);
  const runtime = activeTagRuntimes.get(runtimeKey);
  const isLiveInMemory = Boolean(task && runtime && runtime.taskId === task.id && !runtime.aborted);

  // Auto-recover stale orphaned 'running' DB rows left behind after a server restart
  if (
    task &&
    task.status === 'running' &&
    !isLiveInMemory &&
    Date.now() - new Date(task.updatedAt).getTime() > 3 * 60 * 1000
  ) {
    const now = new Date();
    const [recovered] = await db
      .update(tagTasks)
      .set({ status: 'paused', pausedAt: now, updatedAt: now })
      .where(eq(tagTasks.id, task.id))
      .returning();
    if (recovered) {
      task = recovered;
    }
  }

  const [trackedCountRow, eligibleCountRow, optOutCountRow] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, params.groupId), eq(groupMembers.isBot, false)))
      .then((rows) => rows[0]),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(groupMembers)
      .where(
        and(
          eq(groupMembers.groupId, params.groupId),
          eq(groupMembers.isBot, false),
          sql`${groupMembers.status} NOT IN ('left', 'kicked')`
        )
      )
      .then((rows) => rows[0]),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(tagOptOuts)
      .where(eq(tagOptOuts.groupId, params.groupId))
      .then((rows) => rows[0]),
  ]);

  const trackedMembersCount = trackedCountRow?.count ?? 0;
  const optedOutCount = optOutCountRow?.count ?? 0;
  const eligibleMembersCount = Math.max(0, (eligibleCountRow?.count ?? 0) - optedOutCount);

  if (!task) {
    return {
      task: null,
      requestedTaskId: params.taskId ?? null,
      totalMembers: 0,
      completedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      processedCount: 0,
      remainingCount: 0,
      progressPercent: 0,
      trackedMembersCount,
      eligibleMembersCount,
      optedOutCount,
      isLiveInMemory: false,
    };
  }

  const totalMembers = Math.max(0, task.totalTargets ?? 0);
  const completedCount = Math.max(0, task.taggedCount ?? 0);
  const failedCount = Math.max(0, task.failedCount ?? 0);
  const skippedCount = Math.max(0, task.skippedCount ?? 0);
  const rawProcessed = Math.max(task.cursorIndex ?? 0, completedCount + failedCount);
  const processedCount = Math.min(totalMembers, Math.max(0, rawProcessed));
  const remainingCount =
    task.status === 'completed' ? 0 : Math.max(0, totalMembers - processedCount);
  const progressPercent =
    totalMembers > 0 ? Math.min(100, Math.round((processedCount / totalMembers) * 100)) : 100;

  return {
    task,
    requestedTaskId: params.taskId ?? null,
    totalMembers,
    completedCount,
    failedCount,
    skippedCount,
    processedCount,
    remainingCount,
    progressPercent,
    trackedMembersCount,
    eligibleMembersCount,
    optedOutCount,
    isLiveInMemory,
  };
}

export function formatTagStatusMessage(groupTitle: string, summary: TagTaskStatusSummary): string {
  const safeTitle = escapeHtml(groupTitle);

  if (!summary.task) {
    if (summary.requestedTaskId) {
      return [
        `<b>Tag Task Not Found — ${safeTitle}</b>`,
        '',
        `No tagging task with ID <b>#${summary.requestedTaskId}</b> exists for this group.`,
        'Run <code>/tagstatus</code> without an ID to check the current or most recent tagging task.',
      ].join('\n');
    }

    return [
      `📊 <b>Tagging Status — ${safeTitle}</b>`,
      '',
      '• Active Task: <b>None</b>',
      `• Eligible Tracked Members: <b>${summary.eligibleMembersCount}</b>`,
      `• Total Tracked Non-Bot Members: <b>${summary.trackedMembersCount}</b>`,
      `• Opted-Out Members: <b>${summary.optedOutCount}</b>`,
      '',
      '<i>Admins can start tagging with <code>/tagall</code>, <code>/tagadmins</code>, <code>/tagowner</code>, or <code>/tagonline</code>.</i>',
    ].join('\n');
  }

  const { task } = summary;
  const statusBadgeMap: Record<string, string> = {
    running: '🔄 RUNNING',
    paused: '⏸ PAUSED',
    completed: '✅ COMPLETED',
    stopped: '🛑 STOPPED',
    cancelled: '❌ CANCELLED',
    failed: '⚠️ FAILED',
  };
  const statusBadge = statusBadgeMap[task.status] ?? task.status.toUpperCase();
  const progressBar = buildTagProgressBar(summary.progressPercent, 10);
  const isRunning = task.status === 'running';
  const isPaused = task.status === 'paused';

  const lines = [
    `📊 <b>Tagging Status — ${safeTitle}</b>`,
    '',
    `• Task ID: <b>#${task.id}</b> (${task.tagType.toUpperCase()} · ${task.source.toUpperCase()})`,
    `• Status: <b>${statusBadge}</b>`,
    `• Progress: <code>[${progressBar}]</code> <b>${summary.progressPercent}%</b>`,
    '',
    '<b>Member Progress:</b>',
    `• Total Members: <b>${summary.totalMembers}</b>`,
    `• Completed: <b>${summary.completedCount}</b>`,
    `• Remaining: <b>${summary.remainingCount}</b>`,
  ];

  if (summary.failedCount > 0 || summary.skippedCount > 0) {
    lines.push(
      `• Failed: <b>${summary.failedCount}</b> · Skipped: <b>${summary.skippedCount}</b>`
    );
  }

  lines.push(
    '',
    `• Started By: <b>${escapeHtml(task.startedByName)}</b>`,
    `• Started At: <code>${new Date(task.startedAt).toISOString().replace('T', ' ').slice(0, 19)} UTC</code>`
  );

  if (task.pausedAt && isPaused) {
    lines.push(
      `• Paused At: <code>${new Date(task.pausedAt).toISOString().replace('T', ' ').slice(0, 19)} UTC</code>`
    );
  }
  if (task.completedAt && !isRunning && !isPaused) {
    lines.push(
      `• Finished At: <code>${new Date(task.completedAt).toISOString().replace('T', ' ').slice(0, 19)} UTC</code>`
    );
  }
  if (task.lastError) {
    lines.push(`• Last Error: <code>${escapeHtml(task.lastError)}</code>`);
  }

  lines.push(
    `• Group Roster: <b>${summary.eligibleMembersCount}</b> eligible · <b>${summary.optedOutCount}</b> opted out`
  );

  if (isRunning) {
    lines.push('', '<i>Controls: <code>/tagpause</code> · <code>/tagstop</code> · <code>/tagcancel</code></i>');
  } else if (isPaused) {
    lines.push(
      '',
      '<i>Task is paused. Run <code>/tagresume</code> to continue from the last member, or <code>/tagcancel</code> to abort.</i>'
    );
  }

  return lines.join('\n');
}

async function verifyTagAdminPermission(params: {
  chatId: number | string;
  userId?: number;
  username?: string;
}): Promise<{ allowed: boolean; isCreator: boolean; reason: string }> {
  const platformAdmin = await isAuthorizedTelegramAdmin(params.userId, params.username);
  if (platformAdmin.authorized) {
    return { allowed: true, isCreator: false, reason: 'platform_admin' };
  }
  if (!params.userId) {
    return { allowed: false, isCreator: false, reason: 'missing_user' };
  }
  const tgCheck = await isTelegramChatAdministrator(params.chatId, params.userId);
  return {
    allowed: tgCheck.isAdmin,
    isCreator: tgCheck.status === 'creator',
    reason: tgCheck.isAdmin ? `group_${tgCheck.status}` : tgCheck.error || tgCheck.status,
  };
}

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function sleepInterruptible(
  ms: number,
  runtimeKey: string,
  taskId: number
): Promise<boolean> {
  const stepMs = 200;
  let elapsed = 0;
  while (elapsed < ms) {
    const rt = activeTagRuntimes.get(runtimeKey);
    if (!rt || rt.taskId !== taskId || rt.aborted || rt.paused) {
      return false;
    }
    const chunk = Math.min(stepMs, ms - elapsed);
    await sleepMs(chunk);
    elapsed += chunk;
  }
  const rtAfter = activeTagRuntimes.get(runtimeKey);
  return Boolean(rtAfter && rtAfter.taskId === taskId && !rtAfter.aborted && !rtAfter.paused);
}

async function resolveCandidatesForTagType(params: {
  groupId: number;
  chatId: string;
  tagType: TagType;
}): Promise<{
  ok: boolean;
  error?: string;
  candidates: TagCandidate[];
  skippedCount: number;
  honestyNote: string;
}> {
  const optOutRows = await db
    .select({ telegramUserId: tagOptOuts.telegramUserId })
    .from(tagOptOuts)
    .where(eq(tagOptOuts.groupId, params.groupId));
  const optOutSet = new Set(optOutRows.map((r) => r.telegramUserId));

  const rawCandidates: TagCandidate[] = [];
  let skippedCount = 0;
  let honestyNote = '';

  if (params.tagType === 'admins' || params.tagType === 'owner') {
    const adminsRes = await syncLiveAdminsIntoGroupMembers(params.groupId, params.chatId);
    if (!adminsRes.ok) {
      return {
        ok: false,
        error: `Unable to fetch live group administrators from Telegram API: ${adminsRes.error}`,
        candidates: [],
        skippedCount: 0,
        honestyNote: '',
      };
    }

    const filtered =
      params.tagType === 'owner'
        ? adminsRes.admins.filter((a) => a.status === 'creator')
        : adminsRes.admins;

    for (const a of filtered) {
      const uid = String(a.user.id);
      if (a.user.is_bot || optOutSet.has(uid)) {
        skippedCount += 1;
        continue;
      }
      rawCandidates.push({
        telegramUserId: uid,
        username: a.user.username || null,
        firstName: a.user.first_name || a.user.username || 'Admin',
        isBot: false,
        isAdmin: true,
        status: a.status,
      });
    }

    if (params.tagType === 'owner' && rawCandidates.length === 0) {
      return {
        ok: false,
        error:
          'Telegram did not return a visible non-opted-out group creator (the owner may be anonymous or opted out).',
        candidates: [],
        skippedCount,
        honestyNote: '',
      };
    }
  } else {
    // Sync live admins first so newly added groups immediately have verified members
    await syncLiveAdminsIntoGroupMembers(params.groupId, params.chatId);

    const recentWindowStart = new Date(Date.now() - 30 * 60 * 1000);
    const memberRows = await db
      .select()
      .from(groupMembers)
      .where(
        params.tagType === 'online'
          ? and(
              eq(groupMembers.groupId, params.groupId),
              gte(groupMembers.lastSeenAt, recentWindowStart)
            )
          : eq(groupMembers.groupId, params.groupId)
      )
      .orderBy(desc(groupMembers.lastSeenAt));

    for (const m of memberRows) {
      if (
        m.isBot ||
        m.status === 'left' ||
        m.status === 'kicked' ||
        optOutSet.has(m.telegramUserId)
      ) {
        skippedCount += 1;
        continue;
      }
      rawCandidates.push({
        telegramUserId: m.telegramUserId,
        username: m.username,
        firstName: m.firstName,
        isBot: false,
        isAdmin: m.isAdmin,
        status: m.status,
      });
    }

    if (params.tagType === 'online') {
      honestyNote =
        '<i>Note: Telegram Bot API does not expose live user online status; mentioning members active in the last 30 minutes.</i>';
    }
  }

  const candidates = deduplicateTagCandidates(rawCandidates);
  return { ok: true, candidates, skippedCount, honestyNote };
}

async function executeTagBatchesBackground(params: {
  taskId: number;
  groupId: number;
  runtimeKey: string;
  chatId: string;
  batches: Array<{ text: string; count: number; memberIds: string[] }>;
  initialTaggedCount?: number;
  initialFailedCount?: number;
  initialCursorIndex?: number;
  totalTargets: number;
  batchDelayMs?: number;
  tagType: TagType;
  botContext: ReturnType<typeof getActiveBotContext>;
}): Promise<void> {
  const run = async () => {
    let taggedSoFar = params.initialTaggedCount ?? 0;
    let failedSoFar = params.initialFailedCount ?? 0;
    let cursorSoFar = params.initialCursorIndex ?? 0;
    let lastError: string | null = null;
    let finalStatus: 'completed' | 'paused' | 'stopped' | 'cancelled' | 'failed' = 'completed';
    const delayMs = Math.max(500, Math.min(10000, params.batchDelayMs ?? 1500));

    try {
      for (let i = 0; i < params.batches.length; i++) {
        const runtime = activeTagRuntimes.get(params.runtimeKey);
        if (!runtime || runtime.taskId !== params.taskId) {
          // Check DB to preserve paused vs stopped/cancelled accurately
          const [dbCheck] = await db
            .select({ status: tagTasks.status })
            .from(tagTasks)
            .where(eq(tagTasks.id, params.taskId))
            .limit(1);
          finalStatus = (dbCheck?.status as typeof finalStatus) || 'stopped';
          break;
        }
        if (runtime.paused) {
          finalStatus = 'paused';
          break;
        }
        if (runtime.aborted) {
          finalStatus = runtime.stopReason || 'stopped';
          break;
        }

        // Cross-check DB status in case paused/stopped/cancelled from Member Tag Center or Telegram
        const [dbState] = await db
          .select({ status: tagTasks.status })
          .from(tagTasks)
          .where(eq(tagTasks.id, params.taskId))
          .limit(1);
        if (!dbState || dbState.status !== 'running') {
          finalStatus = (dbState?.status as typeof finalStatus) || 'stopped';
          break;
        }

        const batch = params.batches[i];
        let sendRes = await sendTelegramMessage({
          chatId: params.chatId,
          text: batch.text,
          parseMode: 'HTML',
        });

        // Respect Telegram 429 flood-wait retry_after cleanly
        if (!sendRes.ok && sendRes.errorCode === 429 && sendRes.retryAfter) {
          const waitSec = Math.min(30, Math.max(1, sendRes.retryAfter));
          await writeTagTaskLog({
            taskId: params.taskId,
            groupId: params.groupId,
            level: 'warn',
            event: 'flood_wait',
            message: `Telegram rate limit (429): waiting ${waitSec}s before retrying batch ${i + 1}.`,
            details: { retryAfter: sendRes.retryAfter, batchIndex: i + 1 },
          });
          await sleepInterruptible(waitSec * 1000, params.runtimeKey, params.taskId);
          const rtAfterWait = activeTagRuntimes.get(params.runtimeKey);
          if (!rtAfterWait || rtAfterWait.aborted || rtAfterWait.paused) {
            finalStatus = rtAfterWait?.paused
              ? 'paused'
              : rtAfterWait?.stopReason || 'stopped';
            break;
          }
          sendRes = await sendTelegramMessage({
            chatId: params.chatId,
            text: batch.text,
            parseMode: 'HTML',
          });
        }

        cursorSoFar += batch.count;

        if (sendRes.ok) {
          taggedSoFar += batch.count;
          await db
            .update(tagTasks)
            .set({
              taggedCount: taggedSoFar,
              failedCount: failedSoFar,
              cursorIndex: cursorSoFar,
              updatedAt: new Date(),
            })
            .where(eq(tagTasks.id, params.taskId));

          await writeTagTaskLog({
            taskId: params.taskId,
            groupId: params.groupId,
            level: 'info',
            event: 'batch_sent',
            message: `Batch ${i + 1}/${params.batches.length} delivered (${batch.count} mention${batch.count === 1 ? '' : 's'}; progress ${taggedSoFar}/${params.totalTargets}).`,
            details: { messageId: sendRes.messageId, memberIds: batch.memberIds },
          });
        } else {
          failedSoFar += batch.count;
          lastError = sendRes.error;
          await db
            .update(tagTasks)
            .set({
              taggedCount: taggedSoFar,
              failedCount: failedSoFar,
              cursorIndex: cursorSoFar,
              lastError,
              updatedAt: new Date(),
            })
            .where(eq(tagTasks.id, params.taskId));

          await writeTagTaskLog({
            taskId: params.taskId,
            groupId: params.groupId,
            level: 'error',
            event: 'batch_failed',
            message: `Batch ${i + 1} failed (${batch.count} mention${batch.count === 1 ? '' : 's'}): ${sendRes.error}`,
            details: {
              errorCode: sendRes.errorCode,
              chatInaccessible: sendRes.chatInaccessible,
              memberIds: batch.memberIds,
            },
          });

          if (sendRes.chatInaccessible) {
            finalStatus = 'failed';
            break;
          }
        }

        // Safe rate-limit pacing between batches unless this was the last batch
        if (i < params.batches.length - 1) {
          const canContinue = await sleepInterruptible(delayMs, params.runtimeKey, params.taskId);
          if (!canContinue) {
            const rtCheck = activeTagRuntimes.get(params.runtimeKey);
            if (!rtCheck || rtCheck.taskId !== params.taskId) {
              const [dbCheck] = await db
                .select({ status: tagTasks.status })
                .from(tagTasks)
                .where(eq(tagTasks.id, params.taskId))
                .limit(1);
              finalStatus = (dbCheck?.status as typeof finalStatus) || 'stopped';
            } else {
              finalStatus = rtCheck.paused ? 'paused' : rtCheck.stopReason || 'stopped';
            }
            break;
          }
        }
      }

      // If all batches attempted and every single mention failed, mark task as failed honestly
      if (finalStatus === 'completed' && taggedSoFar === 0 && failedSoFar > 0) {
        finalStatus = 'failed';
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Unexpected tag execution error.';
      finalStatus = 'failed';
      await writeTagTaskLog({
        taskId: params.taskId,
        groupId: params.groupId,
        level: 'error',
        event: 'failed',
        message: lastError,
      });
    } finally {
      const currentRt = activeTagRuntimes.get(params.runtimeKey);
      if (currentRt && currentRt.taskId === params.taskId) {
        activeTagRuntimes.delete(params.runtimeKey);
      }

      const now = new Date();
      if (finalStatus === 'paused') {
        // Preserve paused state & exact cursor so Resume continues cleanly with zero duplicates
        await db
          .update(tagTasks)
          .set({
            status: 'paused',
            taggedCount: taggedSoFar,
            failedCount: failedSoFar,
            cursorIndex: cursorSoFar,
            lastError,
            pausedAt: now,
            updatedAt: now,
          })
          .where(eq(tagTasks.id, params.taskId));
      } else {
        await db
          .update(tagTasks)
          .set({
            status: finalStatus,
            taggedCount: taggedSoFar,
            failedCount: failedSoFar,
            cursorIndex: cursorSoFar,
            lastError,
            pausedAt: null,
            completedAt: now,
            updatedAt: now,
          })
          .where(eq(tagTasks.id, params.taskId));

        await writeTagTaskLog({
          taskId: params.taskId,
          groupId: params.groupId,
          level: finalStatus === 'failed' ? 'error' : 'info',
          event: finalStatus,
          message: `Task #${params.taskId} finished with status ${finalStatus.toUpperCase()} — ${taggedSoFar} mentioned, ${failedSoFar} failed.`,
          details: { taggedCount: taggedSoFar, failedCount: failedSoFar, totalTargets: params.totalTargets },
        });
      }

      // Notify completion in Telegram when multi-batch finished cleanly
      if (finalStatus === 'completed' && params.batches.length > 1) {
        await sendTelegramMessage({
          chatId: params.chatId,
          parseMode: 'HTML',
          text: [
            `✅ <b>Tag Process Completed</b> (Task #${params.taskId})`,
            `• Mentioned: <b>${taggedSoFar}/${params.totalTargets}</b> eligible member(s)`,
            failedSoFar > 0 ? `• Failed Mentions: <b>${failedSoFar}</b>` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        });
      }
    }
  };

  if (params.botContext) {
    await runWithBotContext(params.botContext, run);
  } else {
    await run();
  }
}

export async function startTagTaskFromWeb(params: {
  groupId: number;
  tagType: TagType;
  message?: string;
  actorUid: string;
  actorName: string;
  actorEmail?: string | null;
}): Promise<{
  ok: boolean;
  error?: string;
  cooldownRemainingSeconds?: number;
  task?: typeof tagTasks.$inferSelect;
}> {
  const groupRows = await db
    .select()
    .from(groups)
    .where(and(eq(groups.id, params.groupId), eq(groups.isActive, true)))
    .limit(1);
  const group = groupRows[0];
  if (!group) {
    return { ok: false, error: 'Active verified Telegram group not found.' };
  }

  const chatId = group.telegramChatId;
  const runtimeKey = buildTagRuntimeKey(chatId, null);

  const [existingActive] = await db
    .select({ id: tagTasks.id, status: tagTasks.status })
    .from(tagTasks)
    .where(
      and(
        eq(tagTasks.groupId, group.id),
        inArray(tagTasks.status, ['running', 'paused']),
        sql`${tagTasks.botId} IS NULL`
      )
    )
    .limit(1);

  if (activeTagRuntimes.has(runtimeKey) || existingActive) {
    return {
      ok: false,
      error: `Tag task #${existingActive?.id ?? activeTagRuntimes.get(runtimeKey)?.taskId} is already ${existingActive?.status ?? 'running'} in this group. Pause, resume, stop, or cancel it first.`,
    };
  }

  const settings = await getOrCreateGroupSettings(group.id);
  const cooldownSec = Math.max(10, Math.min(600, settings.tagCooldownSeconds ?? 60));
  const batchSize = Math.max(1, Math.min(10, settings.tagBatchSize ?? 5));
  const batchDelayMs = Math.max(500, Math.min(10000, settings.tagDelayMs ?? 1500));

  const [lastTask] = await db
    .select({ completedAt: tagTasks.completedAt, startedAt: tagTasks.startedAt })
    .from(tagTasks)
    .where(and(eq(tagTasks.groupId, group.id), sql`${tagTasks.botId} IS NULL`))
    .orderBy(desc(tagTasks.startedAt))
    .limit(1);

  const lastTs = lastTask?.completedAt || lastTask?.startedAt;
  if (lastTs && Date.now() - new Date(lastTs).getTime() < cooldownSec * 1000) {
    const remainSec = Math.ceil(
      (cooldownSec * 1000 - (Date.now() - new Date(lastTs).getTime())) / 1000
    );
    return {
      ok: false,
      cooldownRemainingSeconds: remainSec,
      error: `Anti-spam cooldown active for this group. Please wait ${remainSec}s before starting a new tag task.`,
    };
  }

  const resolved = await resolveCandidatesForTagType({
    groupId: group.id,
    chatId,
    tagType: params.tagType,
  });
  if (!resolved.ok) {
    return { ok: false, error: resolved.error || 'Unable to resolve group members.' };
  }
  if (resolved.candidates.length === 0) {
    return {
      ok: false,
      error:
        params.tagType === 'online'
          ? 'No recently active eligible members found in the last 30 minutes.'
          : 'No eligible non-bot, non-opted-out members found in this group yet. Sync live admins or let members interact in the group.',
    };
  }

  const reasonMsg = (params.message?.trim() || settings.tagDefaultMessage?.trim() || '').slice(0, 400);
  const headerHtml = buildTagHeaderHtml({
    tagType: params.tagType,
    reasonMessage: reasonMsg,
    honestyNote: resolved.honestyNote,
  });
  const batches = buildMentionBatches({
    members: resolved.candidates,
    headerHtml,
    batchSize,
    maxChars: 3600,
  });

  const snapshot: TagSnapshotItem[] = resolved.candidates.map((c) => ({
    telegramUserId: c.telegramUserId,
    username: c.username,
    firstName: c.firstName,
  }));

  const [insertedTask] = await db
    .insert(tagTasks)
    .values({
      groupId: group.id,
      telegramChatId: chatId,
      botId: null,
      tagType: params.tagType,
      status: 'running',
      source: 'web',
      startedByTelegramId: `web:${params.actorUid.slice(0, 40)}`,
      startedByName: params.actorName.slice(0, 100) || 'Web Admin',
      reasonMessage: reasonMsg,
      totalTargets: resolved.candidates.length,
      taggedCount: 0,
      skippedCount: resolved.skippedCount,
      failedCount: 0,
      batchSize,
      batchDelayMs,
      cursorIndex: 0,
      targetSnapshot: snapshot,
    })
    .returning();

  activeTagRuntimes.set(runtimeKey, {
    taskId: insertedTask.id,
    groupId: group.id,
    chatId,
    botId: null,
    startedByTelegramId: insertedTask.startedByTelegramId,
    aborted: false,
    paused: false,
    stopReason: null,
  });

  await writeTagTaskLog({
    taskId: insertedTask.id,
    groupId: group.id,
    level: 'info',
    event: 'started',
    message: `Started ${params.tagType.toUpperCase()} tag task from Member Tag Center (${resolved.candidates.length} targets, ${resolved.skippedCount} skipped, ${batches.length} batches).`,
    details: { source: 'web', batchSize, batchDelayMs, actorUid: params.actorUid },
  });

  await writeAuditLog({
    actorUid: params.actorUid,
    actorEmail: params.actorEmail ?? null,
    action: `tag_center_start_${params.tagType}`,
    targetType: 'tag_task',
    targetId: String(insertedTask.id),
    status: 'success',
    details: {
      groupId: group.id,
      totalTargets: resolved.candidates.length,
      skippedCount: resolved.skippedCount,
      batches: batches.length,
    },
  });

  // Run batch delivery asynchronously so API responds immediately and UI tracks real live progress
  void executeTagBatchesBackground({
    taskId: insertedTask.id,
    groupId: group.id,
    runtimeKey,
    chatId,
    batches,
    initialTaggedCount: 0,
    initialFailedCount: 0,
    initialCursorIndex: 0,
    totalTargets: resolved.candidates.length,
    batchDelayMs,
    tagType: params.tagType,
    botContext: null,
  });

  return { ok: true, task: insertedTask };
}

export async function getTagTaskLogs(taskId: number, limit = 100) {
  const safeLimit = Math.max(1, Math.min(200, limit));
  return db
    .select()
    .from(tagTaskLogs)
    .where(eq(tagTaskLogs.taskId, taskId))
    .orderBy(desc(tagTaskLogs.createdAt))
    .limit(safeLimit);
}

export async function updateGroupTagSettings(params: {
  groupId: number;
  actorUid?: string | null;
  actorEmail?: string | null;
  tagCooldownSeconds?: number;
  tagBatchSize?: number;
  tagDelayMs?: number;
  tagDefaultMessage?: string;
}) {
  await getOrCreateGroupSettings(params.groupId);

  const patch: Record<string, unknown> = {
    updatedByUid: params.actorUid ?? null,
    updatedAt: new Date(),
  };

  if (typeof params.tagCooldownSeconds === 'number') {
    patch.tagCooldownSeconds = Math.max(10, Math.min(600, Math.round(params.tagCooldownSeconds)));
  }
  if (typeof params.tagBatchSize === 'number') {
    patch.tagBatchSize = Math.max(1, Math.min(10, Math.round(params.tagBatchSize)));
  }
  if (typeof params.tagDelayMs === 'number') {
    patch.tagDelayMs = Math.max(500, Math.min(10000, Math.round(params.tagDelayMs)));
  }
  if (typeof params.tagDefaultMessage === 'string') {
    patch.tagDefaultMessage = params.tagDefaultMessage.trim().slice(0, 300);
  }

  const [updated] = await db
    .update(groupSettings)
    .set(patch)
    .where(eq(groupSettings.groupId, params.groupId))
    .returning();

  await writeAuditLog({
    actorUid: params.actorUid ?? null,
    actorEmail: params.actorEmail ?? null,
    action: 'tag_center_update_settings',
    targetType: 'group',
    targetId: String(params.groupId),
    status: 'success',
    details: {
      tagCooldownSeconds: updated.tagCooldownSeconds,
      tagBatchSize: updated.tagBatchSize,
      tagDelayMs: updated.tagDelayMs,
    },
  });

  return updated;
}

export async function toggleMemberTagOptOut(params: {
  groupId: number;
  telegramUserId: string;
  optedOut: boolean;
  actorUid: string;
  actorEmail?: string | null;
}) {
  if (params.optedOut) {
    await db
      .insert(tagOptOuts)
      .values({
        groupId: params.groupId,
        telegramUserId: params.telegramUserId,
      })
      .onConflictDoNothing({
        target: [tagOptOuts.groupId, tagOptOuts.telegramUserId],
      });
  } else {
    await db
      .delete(tagOptOuts)
      .where(
        and(
          eq(tagOptOuts.groupId, params.groupId),
          eq(tagOptOuts.telegramUserId, params.telegramUserId)
        )
      );
  }

  await writeAuditLog({
    actorUid: params.actorUid,
    actorEmail: params.actorEmail ?? null,
    action: params.optedOut ? 'tag_center_member_opt_out' : 'tag_center_member_opt_in',
    targetType: 'group',
    targetId: String(params.groupId),
    status: 'success',
    details: { telegramUserId: params.telegramUserId, optedOut: params.optedOut },
  });
}

export async function getTagCenterOverview(params: {
  userUid: string;
  isAdmin: boolean;
  selectedGroupId?: number | null;
}) {
  const authorizedGroups = await db
    .select({
      id: groups.id,
      telegramChatId: groups.telegramChatId,
      title: groups.title,
      username: groups.username,
      memberCount: groups.memberCount,
      botStatus: groups.botStatus,
      isActive: groups.isActive,
      registeredByUid: groups.registeredByUid,
    })
    .from(groups)
    .where(
      params.isAdmin
        ? eq(groups.isActive, true)
        : and(eq(groups.isActive, true), eq(groups.registeredByUid, params.userUid))
    )
    .orderBy(desc(groups.memberCount), desc(groups.id))
    .limit(100);

  const authorizedGroupIds = authorizedGroups.map((g) => g.id);

  if (authorizedGroupIds.length === 0) {
    return {
      kpis: {
        totalRegisteredMembers: 0,
        eligibleMembers: 0,
        adminCount: 0,
        activeTagTasks: 0,
        completedTasks: 0,
        failedTasks: 0,
      },
      groups: [],
      selectedGroup: null,
      settings: null,
      registry: {
        totalTracked: 0,
        telegramMemberCount: 0,
        registryComplete: true,
        eligibleCount: 0,
        adminCount: 0,
        optedOutCount: 0,
        skippedCount: 0,
        members: [],
      },
      activeTasks: [],
      taskHistory: [],
      recentLogs: [],
    };
  }

  const chosenGroup =
    (params.selectedGroupId
      ? authorizedGroups.find((g) => g.id === params.selectedGroupId)
      : null) ?? authorizedGroups[0];

  // Aggregate real KPIs across all authorized groups
  const [allMembers, allOptOuts, allTasks] = await Promise.all([
    db
      .select({
        groupId: groupMembers.groupId,
        telegramUserId: groupMembers.telegramUserId,
        isBot: groupMembers.isBot,
        isAdmin: groupMembers.isAdmin,
        status: groupMembers.status,
      })
      .from(groupMembers)
      .where(inArray(groupMembers.groupId, authorizedGroupIds)),
    db
      .select({
        groupId: tagOptOuts.groupId,
        telegramUserId: tagOptOuts.telegramUserId,
      })
      .from(tagOptOuts)
      .where(inArray(tagOptOuts.groupId, authorizedGroupIds)),
    db
      .select({
        id: tagTasks.id,
        groupId: tagTasks.groupId,
        groupTitle: groups.title,
        telegramChatId: tagTasks.telegramChatId,
        botId: tagTasks.botId,
        tagType: tagTasks.tagType,
        status: tagTasks.status,
        source: tagTasks.source,
        startedByTelegramId: tagTasks.startedByTelegramId,
        startedByName: tagTasks.startedByName,
        reasonMessage: tagTasks.reasonMessage,
        totalTargets: tagTasks.totalTargets,
        taggedCount: tagTasks.taggedCount,
        skippedCount: tagTasks.skippedCount,
        failedCount: tagTasks.failedCount,
        cursorIndex: tagTasks.cursorIndex,
        batchSize: tagTasks.batchSize,
        batchDelayMs: tagTasks.batchDelayMs,
        lastError: tagTasks.lastError,
        startedAt: tagTasks.startedAt,
        pausedAt: tagTasks.pausedAt,
        completedAt: tagTasks.completedAt,
      })
      .from(tagTasks)
      .leftJoin(groups, eq(tagTasks.groupId, groups.id))
      .where(inArray(tagTasks.groupId, authorizedGroupIds))
      .orderBy(desc(tagTasks.startedAt))
      .limit(100),
  ]);

  const optOutKeySet = new Set(allOptOuts.map((o) => `${o.groupId}:${o.telegramUserId}`));

  let totalRegisteredMembers = 0;
  let eligibleMembers = 0;
  let adminCount = 0;
  const trackedPerGroup = new Map<number, number>();
  const eligiblePerGroup = new Map<number, number>();

  for (const m of allMembers) {
    totalRegisteredMembers += 1;
    trackedPerGroup.set(m.groupId, (trackedPerGroup.get(m.groupId) ?? 0) + 1);
    const isLeftOrKicked = m.status === 'left' || m.status === 'kicked';
    const isOptedOut = optOutKeySet.has(`${m.groupId}:${m.telegramUserId}`);
    if (m.isAdmin && !m.isBot && !isLeftOrKicked) {
      adminCount += 1;
    }
    if (!m.isBot && !isLeftOrKicked && !isOptedOut) {
      eligibleMembers += 1;
      eligiblePerGroup.set(m.groupId, (eligiblePerGroup.get(m.groupId) ?? 0) + 1);
    }
  }

  const activeTagTasks = allTasks.filter(
    (t) => t.status === 'running' || t.status === 'paused'
  ).length;
  const completedTasks = allTasks.filter((t) => t.status === 'completed').length;
  const failedTasks = allTasks.filter((t) => t.status === 'failed').length;

  // Detailed registry, settings & logs for the selected group
  const [selectedGroupMembers, selectedSettings, recentLogs] = await Promise.all([
    db
      .select()
      .from(groupMembers)
      .where(eq(groupMembers.groupId, chosenGroup.id))
      .orderBy(desc(groupMembers.isAdmin), desc(groupMembers.lastSeenAt))
      .limit(500),
    getOrCreateGroupSettings(chosenGroup.id),
    db
      .select({
        id: tagTaskLogs.id,
        taskId: tagTaskLogs.taskId,
        groupId: tagTaskLogs.groupId,
        level: tagTaskLogs.level,
        event: tagTaskLogs.event,
        message: tagTaskLogs.message,
        details: tagTaskLogs.details,
        createdAt: tagTaskLogs.createdAt,
      })
      .from(tagTaskLogs)
      .where(eq(tagTaskLogs.groupId, chosenGroup.id))
      .orderBy(desc(tagTaskLogs.createdAt))
      .limit(40),
  ]);

  let selEligible = 0;
  let selAdmins = 0;
  let selOptedOut = 0;
  let selSkipped = 0;

  const formattedMembers = selectedGroupMembers.map((m) => {
    const optedOut = optOutKeySet.has(`${chosenGroup.id}:${m.telegramUserId}`);
    const isLeftOrKicked = m.status === 'left' || m.status === 'kicked';
    let skipReason: string | null = null;
    if (m.isBot) skipReason = 'Bot Account';
    else if (isLeftOrKicked) skipReason = m.status === 'kicked' ? 'Banned/Kicked' : 'Left Group';
    else if (optedOut) skipReason = 'Opted Out';

    const eligible = skipReason === null;
    if (eligible) selEligible += 1;
    else selSkipped += 1;
    if (optedOut) selOptedOut += 1;
    if (m.isAdmin && !m.isBot && !isLeftOrKicked) selAdmins += 1;

    return {
      id: m.id,
      telegramUserId: m.telegramUserId,
      username: m.username,
      firstName: m.firstName,
      lastName: m.lastName,
      isBot: m.isBot,
      isAdmin: m.isAdmin,
      status: m.status,
      messageCount: m.messageCount,
      lastSeenAt: m.lastSeenAt,
      optedOut,
      eligible,
      skipReason,
    };
  });

  const activeTasks = allTasks.filter((t) => t.status === 'running' || t.status === 'paused');

  return {
    kpis: {
      totalRegisteredMembers,
      eligibleMembers,
      adminCount,
      activeTagTasks,
      completedTasks,
      failedTasks,
    },
    groups: authorizedGroups.map((g) => ({
      id: g.id,
      telegramChatId: g.telegramChatId,
      title: g.title,
      username: g.username,
      memberCount: g.memberCount,
      botStatus: g.botStatus,
      trackedCount: trackedPerGroup.get(g.id) ?? 0,
      eligibleCount: eligiblePerGroup.get(g.id) ?? 0,
    })),
    selectedGroup: {
      id: chosenGroup.id,
      telegramChatId: chosenGroup.telegramChatId,
      title: chosenGroup.title,
      username: chosenGroup.username,
      memberCount: chosenGroup.memberCount,
      botStatus: chosenGroup.botStatus,
    },
    settings: {
      tagCooldownSeconds: selectedSettings.tagCooldownSeconds ?? 60,
      tagBatchSize: selectedSettings.tagBatchSize ?? 5,
      tagDelayMs: selectedSettings.tagDelayMs ?? 1500,
      tagDefaultMessage: selectedSettings.tagDefaultMessage ?? '',
    },
    registry: {
      totalTracked: formattedMembers.length,
      telegramMemberCount: chosenGroup.memberCount,
      registryComplete:
        chosenGroup.memberCount <= 0 || formattedMembers.length >= chosenGroup.memberCount,
      eligibleCount: selEligible,
      adminCount: selAdmins,
      optedOutCount: selOptedOut,
      skippedCount: selSkipped,
      members: formattedMembers,
    },
    activeTasks,
    taskHistory: allTasks.slice(0, 40),
    recentLogs,
  };
}

export async function handleTagCommand(params: {
  updateId: number;
  command: string;
  args: string[];
  rawArgsText: string;
  message: BroadcastCommandMessage;
  ensureGroupRegistered: (chatId: string) => Promise<typeof groups.$inferSelect | null>;
}): Promise<{
  handled: boolean;
  failed?: boolean;
  reason: string;
  command: string;
  replyMessageId?: number;
}> {
  const { command, rawArgsText, message, ensureGroupRegistered } = params;
  const chatId = String(message.chat.id);
  const isGroupChat = message.chat.type === 'group' || message.chat.type === 'supergroup';
  const replyToMessageId = isGroupChat ? message.message_id : undefined;
  const activeCtx = getActiveBotContext();
  const botId = activeCtx?.isClone && activeCtx.botId ? activeCtx.botId : null;

  let replyText = '';

  try {
    if (command === 'taghelp') {
      replyText = [
        '<b>KRISH GROUP RANKING PRO — Member Tag Center &amp; Commands</b>',
        '',
        '<b>Admin Tag Commands (Group Admins Only):</b>',
        '• <code>/tagall [message]</code> — Mention all eligible tracked group members in safe batches',
        '• <code>/tagadmins [message]</code> or <code>/admintag [message]</code> — Mention verified Group Admins (live Telegram API)',
        '• <code>/tagowner [message]</code> or <code>/ownertag [message]</code> — Mention the verified Group Owner',
        '• <code>/tagonline [message]</code> — Mention recently active eligible members (last 30 min)*',
        '• <code>/tagpause</code> — Pause an active tag task (keeps progress cursor)',
        '• <code>/tagresume</code> — Resume a paused tag task with zero duplicate mentions',
        '• <code>/tagstop</code> — Stop an active or paused tag task immediately',
        '• <code>/tagcancel</code> or <code>/cancel</code> — Cancel an active or paused tag task',
        '',
        '<b>Member &amp; Status Commands:</b>',
        '• <code>/tagstatus [task_id]</code> — View current tagging progress (total, completed &amp; remaining members)',
        '• <code>/tagoptout</code> — Opt out of group tag mentions',
        '• <code>/tagoptin</code> — Re-enable group tag mentions',
        '• <code>/taghelp</code> — Show this Member Tag help menu',
        '',
        '<i>Safety Protections:</i> Anti-spam cooldown per group, one active task per group, automatic bot &amp; opt-out exclusion, deduplication, and Telegram 429 FloodWait protection.',
        '<i>*Note: Telegram Bot API does not expose live user online status or full silent member lists; only observed eligible members &amp; live admins are tagged (unseen users are never fake-tagged).</i>',
      ].join('\n');
    } else if (!isGroupChat) {
      replyText = `<b>Group Chat Required</b>\nUse <code>/${escapeHtml(command)}</code> inside a Telegram group or supergroup.`;
    } else {
      const group = await ensureGroupRegistered(chatId);
      if (!group) {
        replyText =
          '<b>Group Not Verified</b>\nAdd the bot to this group and run <code>/addgroup</code> first.';
      } else {
        // Record caller as observed member
        if (message.from && !message.from.is_bot) {
          await recordObservedGroupMember({
            groupId: group.id,
            telegramChatId: chatId,
            user: message.from,
            incrementMessages: false,
          });
        }

        if (command === 'tagoptout') {
          if (!message.from?.id) {
            replyText = '<b>Unable to Identify Account</b>';
          } else {
            await db
              .insert(tagOptOuts)
              .values({
                groupId: group.id,
                telegramUserId: String(message.from.id),
              })
              .onConflictDoNothing({
                target: [tagOptOuts.groupId, tagOptOuts.telegramUserId],
              });
            replyText =
              '🔕 <b>Tag Opt-Out Enabled</b>\nYou will be automatically skipped by <code>/tagall</code> and <code>/tagonline</code> in this group. Run <code>/tagoptin</code> anytime to re-enable.';
          }
        } else if (command === 'tagoptin') {
          if (!message.from?.id) {
            replyText = '<b>Unable to Identify Account</b>';
          } else {
            await db
              .delete(tagOptOuts)
              .where(
                and(
                  eq(tagOptOuts.groupId, group.id),
                  eq(tagOptOuts.telegramUserId, String(message.from.id))
                )
              );
            replyText =
              '🔔 <b>Tag Mentions Re-Enabled</b>\nYou are now eligible for group mentions in this chat again.';
          }
        } else if (command === 'tagstatus') {
          const rawTaskArg = params.args[0]?.replace(/^#/, '').trim();
          const requestedTaskId =
            rawTaskArg && /^\d+$/.test(rawTaskArg) ? Number(rawTaskArg) : null;

          const statusSummary = await getTagTaskStatusForGroup({
            groupId: group.id,
            chatId,
            botId,
            taskId: requestedTaskId,
          });

          replyText = formatTagStatusMessage(group.title, statusSummary);
        } else if (command === 'tagpause') {
          const perm = await verifyTagAdminPermission({
            chatId,
            userId: message.from?.id,
            username: message.from?.username,
          });
          const runtime = getActiveTagRuntime(chatId, botId);
          const isStarter =
            runtime && message.from?.id && runtime.startedByTelegramId === String(message.from.id);

          if (!perm.allowed && !isStarter) {
            replyText =
              '<b>Group Administrator Required</b>\nOnly group administrators can pause an active tag process.';
          } else {
            const pauseRes = await pauseActiveTagTaskForChat({
              chatId,
              botId,
              actorLabel:
                message.from?.username || message.from?.first_name || String(message.from?.id || 'admin'),
            });
            if (!pauseRes.paused) {
              replyText = '<b>No Running Tag Process</b>\nThere is currently no running tag task to pause in this group.';
            } else {
              replyText = [
                `⏸ <b>Tag Process Paused</b> (Task #${pauseRes.taskId ?? '—'})`,
                `• Mentioned So Far: <b>${pauseRes.taggedCount ?? 0}/${pauseRes.totalTargets ?? 0}</b>`,
                `• Remaining: <b>${pauseRes.remainingCount ?? 0}</b> member(s)`,
                '• Run <code>/tagresume</code> to continue without duplicates, or <code>/tagcancel</code> to abort.',
              ].join('\n');
            }
          }
        } else if (command === 'tagresume') {
          const perm = await verifyTagAdminPermission({
            chatId,
            userId: message.from?.id,
            username: message.from?.username,
          });
          if (!perm.allowed) {
            replyText =
              '<b>Group Administrator Required</b>\nOnly group administrators can resume a paused tag process.';
          } else {
            const resumeRes = await resumeActiveTagTaskForChat({
              chatId,
              botId,
              actorLabel:
                message.from?.username || message.from?.first_name || String(message.from?.id || 'admin'),
              botContext: activeCtx,
            });
            if (!resumeRes.resumed) {
              replyText = `<b>Unable to Resume</b>\n${escapeHtml(resumeRes.error || 'No paused tag task found in this group.')}`;
            } else if (resumeRes.completedImmediately) {
              replyText = `✅ <b>Tag Task #${resumeRes.taskId} Completed</b>\nAll eligible members had already been processed.`;
            } else {
              replyText = [
                `▶️ <b>Tag Process Resumed</b> (Task #${resumeRes.taskId})`,
                `• Remaining Targets: <b>${resumeRes.remainingCount ?? 0}</b> (zero duplicates)`,
                '• Controls: <code>/tagpause</code> · <code>/tagstop</code> · <code>/tagcancel</code>',
              ].join('\n');
            }
          }
        } else if (command === 'tagstop' || command === 'tagcancel' || command === 'cancel') {
          const perm = await verifyTagAdminPermission({
            chatId,
            userId: message.from?.id,
            username: message.from?.username,
          });
          const runtime = getActiveTagRuntime(chatId, botId);
          const isStarter =
            runtime && message.from?.id && runtime.startedByTelegramId === String(message.from.id);

          if (!perm.allowed && !isStarter) {
            replyText =
              '<b>Group Administrator Required</b>\nOnly group administrators (or the admin who started the tag task) can stop an active tag process.';
          } else {
            const stopStatus = command === 'tagcancel' || command === 'cancel' ? 'cancelled' : 'stopped';
            const stopRes = await stopActiveTagTaskForChat({
              chatId,
              botId,
              stopStatus,
              actorLabel:
                message.from?.username || message.from?.first_name || String(message.from?.id || 'admin'),
            });
            if (!stopRes.stopped) {
              replyText = '<b>No Active Tag Process</b>\nThere is currently no running or paused tag task in this group.';
            } else {
              replyText = `🛑 <b>Tag Process ${stopStatus === 'cancelled' ? 'Cancelled' : 'Stopped'}</b>\n• Task ID: <b>#${stopRes.taskId ?? '—'}</b>\n• Mentions Sent Before Stop: <b>${stopRes.taggedCount ?? 0}/${stopRes.totalTargets ?? 0}</b>`;
            }
          }
        } else {
          // /tagall, /tagadmins, /admintag, /tagowner, /ownertag, /tagonline
          const perm = await verifyTagAdminPermission({
            chatId,
            userId: message.from?.id,
            username: message.from?.username,
          });
          if (!perm.allowed) {
            replyText = `<b>Group Administrator Required</b>\nOnly verified Group Admins can run <code>/${escapeHtml(command)}</code>.`;
          } else {
            const runtimeKey = buildTagRuntimeKey(chatId, botId);
            const existingRuntime = activeTagRuntimes.get(runtimeKey);
            let [existingDbActive] = await db
              .select({ id: tagTasks.id, status: tagTasks.status, updatedAt: tagTasks.updatedAt })
              .from(tagTasks)
              .where(
                and(
                  eq(tagTasks.groupId, group.id),
                  inArray(tagTasks.status, ['running', 'paused']),
                  botId === null ? sql`${tagTasks.botId} IS NULL` : eq(tagTasks.botId, botId)
                )
              )
              .limit(1);

            // Auto-recover orphaned 'running' DB rows left behind after a server restart
            if (
              !existingRuntime &&
              existingDbActive &&
              existingDbActive.status === 'running' &&
              Date.now() - new Date(existingDbActive.updatedAt).getTime() > 3 * 60 * 1000
            ) {
              const now = new Date();
              await db
                .update(tagTasks)
                .set({ status: 'paused', pausedAt: now, updatedAt: now })
                .where(eq(tagTasks.id, existingDbActive.id));
              await writeTagTaskLog({
                taskId: existingDbActive.id,
                groupId: group.id,
                level: 'warn',
                event: 'recovered_paused',
                message: `Interrupted tag task #${existingDbActive.id} was automatically paused after server restart. Use /tagresume or /tagcancel.`,
              });
              existingDbActive = { ...existingDbActive, status: 'paused' };
            }

            if (existingRuntime || existingDbActive) {
              const activeStatus = existingDbActive?.status || 'running';
              replyText = `<b>Tag Process Already ${activeStatus === 'paused' ? 'Paused' : 'Running'}</b>\nTask <b>#${existingRuntime?.taskId ?? existingDbActive?.id}</b> is currently ${activeStatus} in this group.\nRun <code>${activeStatus === 'paused' ? '/tagresume</code> or <code>/tagcancel' : '/tagpause</code>, <code>/tagstop</code>, or <code>/tagcancel'}</code> first.`;
            } else {
              // Anti-spam per-group cooldown check
              const settings = await getOrCreateGroupSettings(group.id);
              const cooldownSec = Math.max(10, Math.min(600, settings.tagCooldownSeconds ?? 60));
              const batchSize = Math.max(1, Math.min(10, settings.tagBatchSize ?? 5));
              const batchDelayMs = Math.max(500, Math.min(10000, settings.tagDelayMs ?? 1500));

              const [lastCompleted] = await db
                .select({ completedAt: tagTasks.completedAt, startedAt: tagTasks.startedAt })
                .from(tagTasks)
                .where(
                  and(
                    eq(tagTasks.groupId, group.id),
                    botId === null ? sql`${tagTasks.botId} IS NULL` : eq(tagTasks.botId, botId)
                  )
                )
                .orderBy(desc(tagTasks.startedAt))
                .limit(1);

              const lastTs = lastCompleted?.completedAt || lastCompleted?.startedAt;
              if (lastTs && Date.now() - new Date(lastTs).getTime() < cooldownSec * 1000) {
                const remainSec = Math.ceil(
                  (cooldownSec * 1000 - (Date.now() - new Date(lastTs).getTime())) / 1000
                );
                replyText = `<b>Anti-Spam Cooldown Active</b>\nPlease wait <b>${remainSec}s</b> before starting another tag process in this group.`;
              } else {
                const tagType: TagType =
                  command === 'tagadmins' || command === 'admintag'
                    ? 'admins'
                    : command === 'tagowner' || command === 'ownertag'
                      ? 'owner'
                      : command === 'tagonline'
                        ? 'online'
                        : 'all';

                const resolved = await resolveCandidatesForTagType({
                  groupId: group.id,
                  chatId,
                  tagType,
                });

                if (!resolved.ok) {
                  replyText = `<b>Tag Task Unavailable</b>\n${escapeHtml(resolved.error || 'Unable to resolve group targets.')}`;
                } else if (resolved.candidates.length === 0) {
                  replyText =
                    tagType === 'online'
                      ? '<b>No Recently Active Eligible Members</b>\nNo non-bot, non-opted-out members have been observed active in this group during the last 30 minutes.\n<i>Note: Telegram Bot API does not expose live user online presence.</i>'
                      : '<b>No Eligible Members Found</b>\nNo active non-bot members are tracked yet for this group (bots and opted-out users are skipped). Members are automatically indexed as they participate in the group.';
                } else {
                  const reasonMsg = (
                    rawArgsText.trim() ||
                    settings.tagDefaultMessage?.trim() ||
                    ''
                  ).slice(0, 400);

                  const headerHtml = buildTagHeaderHtml({
                    tagType,
                    reasonMessage: reasonMsg,
                    honestyNote: resolved.honestyNote,
                  });

                  const batches = buildMentionBatches({
                    members: resolved.candidates,
                    headerHtml,
                    batchSize,
                    maxChars: 3600,
                  });

                  const starterName =
                    message.from?.first_name ||
                    (message.from?.username ? `@${message.from.username}` : 'Admin');

                  const snapshot: TagSnapshotItem[] = resolved.candidates.map((c) => ({
                    telegramUserId: c.telegramUserId,
                    username: c.username,
                    firstName: c.firstName,
                  }));

                  const [insertedTask] = await db
                    .insert(tagTasks)
                    .values({
                      groupId: group.id,
                      telegramChatId: chatId,
                      botId,
                      tagType,
                      status: 'running',
                      source: 'telegram',
                      startedByTelegramId: String(message.from?.id || '0'),
                      startedByName: starterName.slice(0, 100),
                      reasonMessage: reasonMsg,
                      totalTargets: resolved.candidates.length,
                      taggedCount: 0,
                      skippedCount: resolved.skippedCount,
                      failedCount: 0,
                      batchSize,
                      batchDelayMs,
                      cursorIndex: 0,
                      targetSnapshot: snapshot,
                    })
                    .returning();

                  activeTagRuntimes.set(runtimeKey, {
                    taskId: insertedTask.id,
                    groupId: group.id,
                    chatId,
                    botId,
                    startedByTelegramId: String(message.from?.id || '0'),
                    aborted: false,
                    paused: false,
                    stopReason: null,
                  });

                  await writeTagTaskLog({
                    taskId: insertedTask.id,
                    groupId: group.id,
                    level: 'info',
                    event: 'started',
                    message: `Started /${command} by ${starterName} (${resolved.candidates.length} targets, ${resolved.skippedCount} skipped, ${batches.length} batches).`,
                    details: { command, batchSize, batchDelayMs, botId },
                  });

                  await writeAuditLog({
                    action: `tag_task_started_${tagType}`,
                    targetType: 'group',
                    targetId: String(group.id),
                    status: 'success',
                    details: {
                      taskId: insertedTask.id,
                      totalTargets: resolved.candidates.length,
                      skippedCount: resolved.skippedCount,
                      batches: batches.length,
                      botId,
                    },
                  });

                  // Send directly for single-batch (with 429 FloodWait retry), or stream multi-batch
                  if (batches.length === 1) {
                    let sendOne = await sendTelegramMessage({
                      chatId,
                      parseMode: 'HTML',
                      replyToMessageId,
                      text: batches[0].text,
                    });
                    if (!sendOne.ok && sendOne.errorCode === 429 && sendOne.retryAfter) {
                      const waitSec = Math.min(30, Math.max(1, sendOne.retryAfter));
                      await writeTagTaskLog({
                        taskId: insertedTask.id,
                        groupId: group.id,
                        level: 'warn',
                        event: 'flood_wait',
                        message: `Telegram rate limit (429) on single-batch tag: waiting ${waitSec}s before retry.`,
                        details: { retryAfter: sendOne.retryAfter },
                      });
                      await sleepMs(waitSec * 1000);
                      sendOne = await sendTelegramMessage({
                        chatId,
                        parseMode: 'HTML',
                        replyToMessageId,
                        text: batches[0].text,
                      });
                    }
                    activeTagRuntimes.delete(runtimeKey);
                    const now = new Date();
                    await db
                      .update(tagTasks)
                      .set({
                        status: sendOne.ok ? 'completed' : 'failed',
                        taggedCount: sendOne.ok ? batches[0].count : 0,
                        failedCount: sendOne.ok ? 0 : batches[0].count,
                        cursorIndex: batches[0].count,
                        lastError: sendOne.ok ? null : sendOne.error,
                        completedAt: now,
                        updatedAt: now,
                      })
                      .where(eq(tagTasks.id, insertedTask.id));

                    await writeTagTaskLog({
                      taskId: insertedTask.id,
                      groupId: group.id,
                      level: sendOne.ok ? 'info' : 'error',
                      event: sendOne.ok ? 'completed' : 'failed',
                      message: sendOne.ok
                        ? `Single-batch task #${insertedTask.id} completed (${batches[0].count} mentioned).`
                        : `Single-batch task #${insertedTask.id} failed: ${sendOne.error}`,
                    });

                    return {
                      handled: sendOne.ok,
                      failed: !sendOne.ok,
                      reason: sendOne.ok ? `tag_${tagType}_completed` : `tag_${tagType}_failed`,
                      command,
                      replyMessageId: sendOne.ok ? sendOne.messageId : undefined,
                    };
                  }

                  const ackRes = await sendTelegramMessage({
                    chatId,
                    parseMode: 'HTML',
                    replyToMessageId,
                    text: [
                      `🚀 <b>Tag Process Started (Task #${insertedTask.id})</b>`,
                      `• Type: <b>${tagType.toUpperCase()}</b>`,
                      `• Eligible Targets: <b>${resolved.candidates.length}</b> (${batches.length} safe batches · ${resolved.skippedCount} skipped)`,
                      '• Controls: <code>/tagpause</code> · <code>/tagresume</code> · <code>/tagstop</code> · <code>/tagcancel</code>',
                    ].join('\n'),
                  });

                  // Launch rate-limited background batch runner preserving clone bot context
                  void executeTagBatchesBackground({
                    taskId: insertedTask.id,
                    groupId: group.id,
                    runtimeKey,
                    chatId,
                    batches,
                    initialTaggedCount: 0,
                    initialFailedCount: 0,
                    initialCursorIndex: 0,
                    totalTargets: resolved.candidates.length,
                    batchDelayMs,
                    tagType,
                    botContext: activeCtx,
                  });

                  return {
                    handled: ackRes.ok,
                    failed: !ackRes.ok,
                    reason: `tag_${tagType}_started`,
                    command,
                    replyMessageId: ackRes.ok ? ackRes.messageId : undefined,
                  };
                }
              }
            }
          }
        }
      }
    }
  } catch (err) {
    console.error(`[TagSystem] Error handling /${command}:`, err);
    replyText = `<b>Tag Command Error</b>\n${escapeHtml(err instanceof Error ? err.message : 'Unexpected error.')}`;
  }

  const sent = await sendTelegramMessage({
    chatId,
    parseMode: 'HTML',
    replyToMessageId,
    text: replyText || '<b>Tag Command Processed</b>',
  });

  return {
    handled: sent.ok,
    failed: !sent.ok,
    reason: sent.ok ? `tag_command_${command}` : `telegram_send_failed:${sent.error}`,
    command,
    replyMessageId: sent.ok ? sent.messageId : undefined,
  };
}
