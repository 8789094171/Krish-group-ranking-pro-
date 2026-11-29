import type express from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { groups, tagTasks } from '../db/schema.ts';
import { type AuthRequest, requireAuth } from '../middleware/auth.ts';
import {
  cancelTagTaskById,
  getTagCenterOverview,
  getTagTaskLogs,
  pauseTagTaskById,
  resumeTagTaskById,
  startTagTaskFromWeb,
  stopTagTaskById,
  syncLiveAdminsIntoGroupMembers,
  toggleMemberTagOptOut,
  updateGroupTagSettings,
} from './tag-system.ts';

async function verifyGroupTagAuthorization(req: AuthRequest, groupId: number) {
  const rows = await db
    .select({
      id: groups.id,
      telegramChatId: groups.telegramChatId,
      title: groups.title,
      registeredByUid: groups.registeredByUid,
      isActive: groups.isActive,
    })
    .from(groups)
    .where(eq(groups.id, groupId))
    .limit(1);

  const group = rows[0];
  if (!group) {
    return { ok: false as const, status: 404, error: 'Verified Telegram group not found.' };
  }

  const isAdmin = req.user?.role === 'admin';
  const isOwner = Boolean(req.user?.uid && group.registeredByUid === req.user.uid);
  if (!isAdmin && !isOwner) {
    return {
      ok: false as const,
      status: 403,
      error: 'Only the group owner or a platform administrator can manage tagging for this group.',
    };
  }

  return { ok: true as const, group };
}

async function verifyTaskTagAuthorization(req: AuthRequest, taskId: number) {
  const rows = await db.select().from(tagTasks).where(eq(tagTasks.id, taskId)).limit(1);
  const task = rows[0];
  if (!task) {
    return { ok: false as const, status: 404, error: 'Tag task not found.' };
  }

  const groupAuth = await verifyGroupTagAuthorization(req, task.groupId);
  if (!groupAuth.ok) return groupAuth;

  return { ok: true as const, task, group: groupAuth.group };
}

const startTaskSchema = z.object({
  groupId: z.number().int().positive(),
  tagType: z.enum(['all', 'admins', 'owner', 'online']),
  message: z.string().trim().max(400).optional().default(''),
});

const updateSettingsSchema = z.object({
  tagCooldownSeconds: z.number().int().min(10).max(600).optional(),
  tagBatchSize: z.number().int().min(1).max(10).optional(),
  tagDelayMs: z.number().int().min(500).max(10000).optional(),
  tagDefaultMessage: z.string().trim().max(300).optional(),
});

const optOutSchema = z.object({
  optedOut: z.boolean(),
});

export function registerTagCenterRoutes(app: express.Express) {
  // 1. Live Member Tag Center Overview (KPIs, Groups, Member Registry, Active Tasks, History, Logs, Settings)
  app.get('/api/tag-center/overview', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rawGroupId = req.query.groupId;
      const selectedGroupId =
        typeof rawGroupId === 'string' && /^\d+$/.test(rawGroupId) ? Number(rawGroupId) : null;

      const overview = await getTagCenterOverview({
        userUid: req.user!.uid,
        isAdmin: req.user!.role === 'admin',
        selectedGroupId,
      });

      res.json(overview);
    } catch (err) {
      console.error('[Tag Center Overview Error]', err);
      res.status(500).json({ error: 'Unable to load Member Tag Center data.' });
    }
  });

  // 2. Start Real Telegram Tag Task from Website Tag Center
  app.post('/api/tag-center/tasks/start', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = startTaskSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid tag task payload.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const authCheck = await verifyGroupTagAuthorization(req, parsed.data.groupId);
      if (!authCheck.ok) {
        res.status(authCheck.status).json({ error: authCheck.error });
        return;
      }

      const result = await startTagTaskFromWeb({
        groupId: parsed.data.groupId,
        tagType: parsed.data.tagType,
        message: parsed.data.message,
        actorUid: req.user!.uid,
        actorName: req.user!.displayName || req.user!.email || 'Web Admin',
        actorEmail: req.user!.email,
      });

      if (!result.ok) {
        res.status(result.cooldownRemainingSeconds ? 429 : 400).json({
          error: result.error,
          cooldownRemainingSeconds: result.cooldownRemainingSeconds,
        });
        return;
      }

      res.status(201).json({ ok: true, task: result.task });
    } catch (err) {
      console.error('[Tag Center Start Error]', err);
      res.status(500).json({ error: 'Unable to start tag task.' });
    }
  });

  // 3. Pause Running Tag Task (preserves cursor for zero-duplicate Resume)
  app.post('/api/tag-center/tasks/:id/pause', requireAuth, async (req: AuthRequest, res) => {
    try {
      const taskId = Number(req.params.id);
      if (!Number.isInteger(taskId) || taskId <= 0) {
        res.status(400).json({ error: 'Invalid tag task ID.' });
        return;
      }

      const authCheck = await verifyTaskTagAuthorization(req, taskId);
      if (!authCheck.ok) {
        res.status(authCheck.status).json({ error: authCheck.error });
        return;
      }

      const result = await pauseTagTaskById({
        taskId,
        actorUid: req.user!.uid,
        actorEmail: req.user!.email,
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    } catch (err) {
      console.error('[Tag Center Pause Error]', err);
      res.status(500).json({ error: 'Unable to pause tag task.' });
    }
  });

  // 4. Resume Paused Tag Task (continues from cursorIndex without duplicates)
  app.post('/api/tag-center/tasks/:id/resume', requireAuth, async (req: AuthRequest, res) => {
    try {
      const taskId = Number(req.params.id);
      if (!Number.isInteger(taskId) || taskId <= 0) {
        res.status(400).json({ error: 'Invalid tag task ID.' });
        return;
      }

      const authCheck = await verifyTaskTagAuthorization(req, taskId);
      if (!authCheck.ok) {
        res.status(authCheck.status).json({ error: authCheck.error });
        return;
      }

      const result = await resumeTagTaskById({
        taskId,
        actorUid: req.user!.uid,
        actorEmail: req.user!.email,
        actorLabel: req.user!.displayName || req.user!.email || 'Web Admin',
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    } catch (err) {
      console.error('[Tag Center Resume Error]', err);
      res.status(500).json({ error: 'Unable to resume tag task.' });
    }
  });

  // 5. Stop Active or Paused Tag Task
  app.post('/api/tag-center/tasks/:id/stop', requireAuth, async (req: AuthRequest, res) => {
    try {
      const taskId = Number(req.params.id);
      if (!Number.isInteger(taskId) || taskId <= 0) {
        res.status(400).json({ error: 'Invalid tag task ID.' });
        return;
      }

      const authCheck = await verifyTaskTagAuthorization(req, taskId);
      if (!authCheck.ok) {
        res.status(authCheck.status).json({ error: authCheck.error });
        return;
      }

      const result = await stopTagTaskById({
        taskId,
        stopStatus: 'stopped',
        actorUid: req.user!.uid,
        actorEmail: req.user!.email,
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    } catch (err) {
      console.error('[Tag Center Stop Error]', err);
      res.status(500).json({ error: 'Unable to stop tag task.' });
    }
  });

  // 6. Cancel Active or Paused Tag Task
  app.post('/api/tag-center/tasks/:id/cancel', requireAuth, async (req: AuthRequest, res) => {
    try {
      const taskId = Number(req.params.id);
      if (!Number.isInteger(taskId) || taskId <= 0) {
        res.status(400).json({ error: 'Invalid tag task ID.' });
        return;
      }

      const authCheck = await verifyTaskTagAuthorization(req, taskId);
      if (!authCheck.ok) {
        res.status(authCheck.status).json({ error: authCheck.error });
        return;
      }

      const result = await cancelTagTaskById({
        taskId,
        actorUid: req.user!.uid,
        actorEmail: req.user!.email,
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    } catch (err) {
      console.error('[Tag Center Cancel Error]', err);
      res.status(500).json({ error: 'Unable to cancel tag task.' });
    }
  });

  // 7. Real Per-Task Logs & Failed Mention Details
  app.get('/api/tag-center/tasks/:id/logs', requireAuth, async (req: AuthRequest, res) => {
    try {
      const taskId = Number(req.params.id);
      if (!Number.isInteger(taskId) || taskId <= 0) {
        res.status(400).json({ error: 'Invalid tag task ID.' });
        return;
      }

      const authCheck = await verifyTaskTagAuthorization(req, taskId);
      if (!authCheck.ok) {
        res.status(authCheck.status).json({ error: authCheck.error });
        return;
      }

      const logs = await getTagTaskLogs(taskId, 100);
      res.json({ task: authCheck.task, logs });
    } catch (err) {
      console.error('[Tag Center Task Logs Error]', err);
      res.status(500).json({ error: 'Unable to load task logs.' });
    }
  });

  // 8. Sync Live Group Administrators from Telegram Bot API into Member Registry
  app.post('/api/tag-center/groups/:groupId/sync-admins', requireAuth, async (req: AuthRequest, res) => {
    try {
      const groupId = Number(req.params.groupId);
      if (!Number.isInteger(groupId) || groupId <= 0) {
        res.status(400).json({ error: 'Invalid group ID.' });
        return;
      }

      const authCheck = await verifyGroupTagAuthorization(req, groupId);
      if (!authCheck.ok) {
        res.status(authCheck.status).json({ error: authCheck.error });
        return;
      }

      const syncRes = await syncLiveAdminsIntoGroupMembers(
        authCheck.group.id,
        authCheck.group.telegramChatId
      );
      if (!syncRes.ok) {
        res.status(502).json({ error: `Telegram API error: ${syncRes.error}` });
        return;
      }

      res.json({
        ok: true,
        syncedAdminsCount: syncRes.admins.length,
        groupTitle: authCheck.group.title,
      });
    } catch (err) {
      console.error('[Tag Center Sync Admins Error]', err);
      res.status(500).json({ error: 'Unable to sync group administrators.' });
    }
  });

  // 9. Update Per-Group Tag Settings (Cooldown, Batch Size, Delay, Default Message)
  app.patch('/api/tag-center/groups/:groupId/settings', requireAuth, async (req: AuthRequest, res) => {
    try {
      const groupId = Number(req.params.groupId);
      if (!Number.isInteger(groupId) || groupId <= 0) {
        res.status(400).json({ error: 'Invalid group ID.' });
        return;
      }

      const authCheck = await verifyGroupTagAuthorization(req, groupId);
      if (!authCheck.ok) {
        res.status(authCheck.status).json({ error: authCheck.error });
        return;
      }

      const parsed = updateSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid tag settings payload.',
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const updated = await updateGroupTagSettings({
        groupId,
        actorUid: req.user!.uid,
        actorEmail: req.user!.email,
        ...parsed.data,
      });

      res.json({
        ok: true,
        settings: {
          tagCooldownSeconds: updated.tagCooldownSeconds,
          tagBatchSize: updated.tagBatchSize,
          tagDelayMs: updated.tagDelayMs,
          tagDefaultMessage: updated.tagDefaultMessage,
        },
      });
    } catch (err) {
      console.error('[Tag Center Update Settings Error]', err);
      res.status(500).json({ error: 'Unable to save group tag settings.' });
    }
  });

  // 10. Toggle Member Tag Opt-Out Status in Registry
  app.post(
    '/api/tag-center/groups/:groupId/members/:telegramUserId/opt-out',
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const groupId = Number(req.params.groupId);
        const telegramUserId = String(req.params.telegramUserId || '').trim();
        if (!Number.isInteger(groupId) || groupId <= 0 || !/^\d{3,20}$/.test(telegramUserId)) {
          res.status(400).json({ error: 'Invalid group ID or Telegram user ID.' });
          return;
        }

        const authCheck = await verifyGroupTagAuthorization(req, groupId);
        if (!authCheck.ok) {
          res.status(authCheck.status).json({ error: authCheck.error });
          return;
        }

        const parsed = optOutSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'optedOut boolean is required.' });
          return;
        }

        await toggleMemberTagOptOut({
          groupId,
          telegramUserId,
          optedOut: parsed.data.optedOut,
          actorUid: req.user!.uid,
          actorEmail: req.user!.email,
        });

        res.json({ ok: true, telegramUserId, optedOut: parsed.data.optedOut });
      } catch (err) {
        console.error('[Tag Center Opt-Out Toggle Error]', err);
        res.status(500).json({ error: 'Unable to update member opt-out preference.' });
      }
    }
  );
}
