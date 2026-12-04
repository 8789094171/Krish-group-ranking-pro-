import type { Express, Request, Response } from 'express';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  groupFreePermissions,
  groupMembers,
  groups,
  telegramUsers,
} from '../db/schema.ts';
import { type AuthRequest, type ProfileRecord, requireAuth } from '../middleware/auth.ts';
import { createRateLimiter, maintenanceMutationGuard } from './platform-routes.ts';

function getClientIp(req: Request): string | null {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string') return fwd.split(',')[0].trim();
  return req.socket.remoteAddress || null;
}
import {
  getAllFreeGroupSnapshot,
  grantAllFreePermission,
  revokeAllFreePermission,
} from './free-permissions.ts';
import { getTelegramChatMember, isTelegramChatAdministrator } from './telegram.ts';

const grantFreeSchema = z.object({
  telegramUserId: z.string().trim().max(32).optional(),
  username: z.string().trim().max(64).optional(),
  firstName: z.string().trim().max(120).optional(),
  lastName: z.string().trim().max(120).optional(),
  note: z.string().trim().max(240).optional(),
});

const revokeFreeSchema = z.object({
  telegramUserId: z.string().trim().min(3).max(32),
  reason: z.string().trim().max(240).optional(),
});

export async function canManageGroupAllFree(
  profile: ProfileRecord,
  group: typeof groups.$inferSelect
): Promise<boolean> {
  if (profile.role === 'admin') return true;
  if (group.registeredByUid && group.registeredByUid === profile.uid) return true;
  if (profile.telegramUserId && group.ownerTelegramId && profile.telegramUserId === group.ownerTelegramId) {
    return true;
  }
  if (profile.telegramUserId && /^\d{3,20}$/.test(profile.telegramUserId)) {
    // Check live Telegram admin status first, then fall back to verified admin flag in groupMembers
    const live = await isTelegramChatAdministrator(
      group.telegramChatId,
      Number(profile.telegramUserId)
    );
    if (live.isAdmin) return true;

    const [memberAdmin] = await db
      .select({ isAdmin: groupMembers.isAdmin })
      .from(groupMembers)
      .where(
        and(
          eq(groupMembers.groupId, group.id),
          eq(groupMembers.telegramUserId, profile.telegramUserId),
          eq(groupMembers.isAdmin, true)
        )
      )
      .limit(1);
    if (memberAdmin?.isAdmin) return true;
  }
  return false;
}

async function authorizeGroupFreeRequest(
  req: AuthRequest,
  res: Response
): Promise<typeof groups.$inferSelect | null> {
  const groupId = Number(req.params.groupId);
  if (!Number.isInteger(groupId) || groupId <= 0) {
    res.status(400).json({ error: 'Invalid group ID.' });
    return null;
  }

  const [group] = await db.select().from(groups).where(eq(groups.id, groupId)).limit(1);
  if (!group) {
    res.status(404).json({ error: 'Group not found.' });
    return null;
  }

  const allowed = await canManageGroupAllFree(req.profile!, group);
  if (!allowed) {
    res.status(403).json({
      error:
        'Only verified Telegram group administrators or authorized group owners can manage ALL FREE permissions.',
    });
    return null;
  }

  return group;
}

export function registerFreeRoutes(app: Express): void {
  const mutationLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    keyPrefix: 'all-free-mutation',
  });

  // 1. List groups this authenticated admin/owner is authorized to manage for ALL FREE
  app.get('/api/free-manager/groups', requireAuth, async (req: AuthRequest, res) => {
    try {
      const profile = req.profile!;
      let candidateGroups: Array<typeof groups.$inferSelect> = [];

      if (profile.role === 'admin') {
        candidateGroups = await db
          .select()
          .from(groups)
          .where(eq(groups.isActive, true))
          .orderBy(desc(groups.allTimeScore))
          .limit(200);
      } else {
        const ownershipConditions = [eq(groups.registeredByUid, profile.uid)];
        if (profile.telegramUserId) {
          ownershipConditions.push(eq(groups.ownerTelegramId, profile.telegramUserId));
        }

        const adminGroupIds: number[] = [];
        if (profile.telegramUserId) {
          const adminMemberships = await db
            .select({ groupId: groupMembers.groupId })
            .from(groupMembers)
            .where(
              and(
                eq(groupMembers.telegramUserId, profile.telegramUserId),
                eq(groupMembers.isAdmin, true)
              )
            );
          for (const row of adminMemberships) {
            adminGroupIds.push(row.groupId);
          }
        }

        const cond =
          adminGroupIds.length > 0
            ? or(...ownershipConditions, inArray(groups.id, adminGroupIds))
            : ownershipConditions.length > 1
            ? or(...ownershipConditions)
            : ownershipConditions[0];

        candidateGroups = await db
          .select()
          .from(groups)
          .where(and(eq(groups.isActive, true), cond))
          .orderBy(desc(groups.allTimeScore))
          .limit(200);
      }

      const groupIds = candidateGroups.map((g) => g.id);
      const activeCountMap = new Map<number, number>();

      if (groupIds.length > 0) {
        const counts = await db
          .select({
            groupId: groupFreePermissions.groupId,
            count: sql<number>`count(*)::int`,
          })
          .from(groupFreePermissions)
          .where(
            and(
              inArray(groupFreePermissions.groupId, groupIds),
              eq(groupFreePermissions.isActive, true)
            )
          )
          .groupBy(groupFreePermissions.groupId);

        for (const c of counts) {
          activeCountMap.set(c.groupId, Number(c.count || 0));
        }
      }

      res.json({
        groups: candidateGroups.map((g) => ({
          id: g.id,
          title: g.title,
          telegramChatId: g.telegramChatId,
          username: g.username,
          memberCount: g.memberCount,
          botStatus: g.botStatus,
          activeFreeCount: activeCountMap.get(g.id) ?? 0,
        })),
      });
    } catch (err) {
      console.error('[FreeManager] Failed to list groups:', err);
      res.status(500).json({ error: 'Unable to load authorized groups.' });
    }
  });

  // 2. Get full ALL FREE snapshot (overview, active count, active table, searchable members, audit log)
  app.get('/api/free-manager/groups/:groupId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const group = await authorizeGroupFreeRequest(req, res);
      if (!group) return;

      const search = typeof req.query.q === 'string' ? req.query.q : '';
      const snapshot = await getAllFreeGroupSnapshot(group.id, search);
      if (!snapshot) {
        res.status(404).json({ error: 'Group not found.' });
        return;
      }

      res.json(snapshot);
    } catch (err) {
      console.error('[FreeManager] Failed to load group snapshot:', err);
      res.status(500).json({ error: 'Unable to load ALL FREE management data.' });
    }
  });

  // 3. Grant ALL FREE to a member in this specific group
  app.post(
    '/api/free-manager/groups/:groupId/grant',
    requireAuth,
    maintenanceMutationGuard,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      try {
        const group = await authorizeGroupFreeRequest(req, res);
        if (!group) return;

        const parsed = grantFreeSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request payload.' });
          return;
        }

        let targetUserId = parsed.data.telegramUserId?.trim() || '';
        let firstName = parsed.data.firstName?.trim() || '';
        let lastName = parsed.data.lastName?.trim() || null;
        let username = parsed.data.username?.replace(/^@/, '').trim() || null;

        // If username or @handle was supplied in telegramUserId field, resolve it cleanly
        if (targetUserId.startsWith('@') || (!targetUserId && username)) {
          const lookupHandle = (targetUserId.startsWith('@') ? targetUserId.slice(1) : username || '')
            .trim()
            .toLowerCase();
          if (!lookupHandle) {
            res.status(400).json({ error: 'Provide a valid numeric Telegram User ID or @username.' });
            return;
          }

          const [memberMatch] = await db
            .select()
            .from(groupMembers)
            .where(
              and(
                eq(groupMembers.groupId, group.id),
                sql`lower(${groupMembers.username}) = ${lookupHandle}`
              )
            )
            .limit(1);

          if (memberMatch) {
            if (memberMatch.isBot) {
              res.status(400).json({ error: 'Bots cannot receive member ALL FREE permissions.' });
              return;
            }
            targetUserId = memberMatch.telegramUserId;
            firstName = firstName || memberMatch.firstName;
            lastName = lastName || memberMatch.lastName;
            username = memberMatch.username || lookupHandle;
          } else {
            const [tgUserMatch] = await db
              .select()
              .from(telegramUsers)
              .where(sql`lower(${telegramUsers.username}) = ${lookupHandle}`)
              .limit(1);

            if (!tgUserMatch) {
              res.status(404).json({
                error: `Member @${lookupHandle} has not been observed yet. Enter their numeric Telegram User ID instead.`,
              });
              return;
            }
            targetUserId = tgUserMatch.telegramUserId;
            firstName = firstName || tgUserMatch.firstName || lookupHandle;
            lastName = lastName || tgUserMatch.lastName;
            username = tgUserMatch.username || lookupHandle;
          }
        }

        if (!/^\d{3,20}$/.test(targetUserId)) {
          res.status(400).json({ error: 'A valid numeric Telegram User ID (or known @username) is required.' });
          return;
        }

        // Check if target is a bot in observed members or live Telegram lookup
        const [observedBotCheck] = await db
          .select({ isBot: groupMembers.isBot })
          .from(groupMembers)
          .where(
            and(eq(groupMembers.groupId, group.id), eq(groupMembers.telegramUserId, targetUserId))
          )
          .limit(1);
        if (observedBotCheck?.isBot) {
          res.status(400).json({ error: 'Bots cannot be granted member ALL FREE permissions.' });
          return;
        }

        if (!firstName) {
          const liveMember = await getTelegramChatMember(group.telegramChatId, Number(targetUserId));
          if (liveMember.ok && liveMember.member?.user) {
            if (liveMember.member.user.is_bot) {
              res.status(400).json({ error: 'Bots cannot be granted member ALL FREE permissions.' });
              return;
            }
            firstName = liveMember.member.user.first_name || firstName;
            username = username || liveMember.member.user.username || null;
          }
        }

        const profile = req.profile!;
        const actorName = profile.displayName?.trim() || profile.email;

        const granted = await grantAllFreePermission({
          groupId: group.id,
          telegramChatId: group.telegramChatId,
          telegramUserId: targetUserId,
          firstName: firstName || undefined,
          lastName,
          username,
          grantedByTelegramId: profile.telegramUserId || null,
          grantedByUid: profile.uid,
          grantedByName: actorName,
          source: 'dashboard',
          note: parsed.data.note || null,
          ipAddress: getClientIp(req),
        });

        const snapshot = await getAllFreeGroupSnapshot(group.id);
        res.json({ ok: true, granted, snapshot });
      } catch (err) {
        console.error('[FreeManager] Grant failed:', err);
        res.status(500).json({ error: 'Unable to grant ALL FREE permission.' });
      }
    }
  );

  // 4. Revoke ALL FREE from a member in this specific group
  app.post(
    '/api/free-manager/groups/:groupId/revoke',
    requireAuth,
    maintenanceMutationGuard,
    mutationLimiter,
    async (req: AuthRequest, res) => {
      try {
        const group = await authorizeGroupFreeRequest(req, res);
        if (!group) return;

        const parsed = revokeFreeSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request payload.' });
          return;
        }

        const cleanUserId = parsed.data.telegramUserId.trim();
        if (!/^\d{3,20}$/.test(cleanUserId)) {
          res.status(400).json({ error: 'A valid numeric Telegram User ID is required.' });
          return;
        }

        const profile = req.profile!;
        const actorName = profile.displayName?.trim() || profile.email;

        const result = await revokeAllFreePermission({
          groupId: group.id,
          telegramChatId: group.telegramChatId,
          telegramUserId: cleanUserId,
          actorTelegramId: profile.telegramUserId || null,
          actorUid: profile.uid,
          actorName,
          source: 'dashboard',
          reason: parsed.data.reason || null,
          ipAddress: getClientIp(req),
        });

        const snapshot = await getAllFreeGroupSnapshot(group.id);
        res.json({ ok: true, revoked: result.revoked, wasActive: result.wasActive, snapshot });
      } catch (err) {
        console.error('[FreeManager] Revoke failed:', err);
        res.status(500).json({ error: 'Unable to revoke ALL FREE permission.' });
      }
    }
  );
}
