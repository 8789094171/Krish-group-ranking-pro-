import { desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { auditLogs, profiles } from './schema.ts';

const DEFAULT_INITIAL_ADMIN_EMAIL = 'sp.nke21@gmail.com';

function isBootstrapAdminEmail(email: string): boolean {
  const configured = (process.env.INITIAL_ADMIN_EMAIL || DEFAULT_INITIAL_ADMIN_EMAIL)
    .trim()
    .toLowerCase();
  return configured.length > 0 && email.trim().toLowerCase() === configured;
}

export async function getOrCreateProfile(params: {
  uid: string;
  email: string;
  displayName?: string;
  photoUrl?: string | null;
}) {
  try {
    const normalizedEmail = params.email.trim().toLowerCase();
    const fallbackName =
      params.displayName?.trim() || normalizedEmail.split('@')[0] || 'Member';
    const initialRole = isBootstrapAdminEmail(normalizedEmail) ? 'admin' : 'member';

    const existing = await db
      .select()
      .from(profiles)
      .where(eq(profiles.uid, params.uid))
      .limit(1);

    if (existing.length > 0) {
      const current = existing[0];
      const nextRole =
        isBootstrapAdminEmail(normalizedEmail) && current.role !== 'admin'
          ? 'admin'
          : current.role;

      const updated = await db
        .update(profiles)
        .set({
          email: normalizedEmail,
          photoUrl: params.photoUrl ?? current.photoUrl,
          role: nextRole,
          updatedAt: new Date(),
        })
        .where(eq(profiles.uid, params.uid))
        .returning();

      return updated[0];
    }

    const inserted = await db
      .insert(profiles)
      .values({
        uid: params.uid,
        email: normalizedEmail,
        displayName: fallbackName,
        photoUrl: params.photoUrl ?? null,
        role: initialRole,
      })
      .onConflictDoUpdate({
        target: profiles.uid,
        set: {
          email: normalizedEmail,
          photoUrl: params.photoUrl ?? null,
          updatedAt: new Date(),
        },
      })
      .returning();

    return inserted[0];
  } catch (error) {
    console.error('Database profile sync failed:', error);
    throw new Error('Unable to synchronize user profile.', { cause: error });
  }
}

export async function updateProfileDetails(
  uid: string,
  updates: {
    displayName?: string;
    telegramHandle?: string | null;
    telegramUserId?: string | null;
  }
) {
  try {
    const setPayload: {
      displayName?: string;
      telegramHandle?: string | null;
      telegramUserId?: string | null;
      updatedAt: Date;
    } = {
      updatedAt: new Date(),
    };

    if (updates.displayName !== undefined) {
      setPayload.displayName = updates.displayName.trim();
    }
    if (updates.telegramHandle !== undefined) {
      setPayload.telegramHandle = updates.telegramHandle
        ? updates.telegramHandle.replace(/^@/, '').trim()
        : null;
    }
    if (updates.telegramUserId !== undefined) {
      setPayload.telegramUserId = updates.telegramUserId
        ? updates.telegramUserId.trim()
        : null;
    }

    const rows = await db
      .update(profiles)
      .set(setPayload)
      .where(eq(profiles.uid, uid))
      .returning();

    return rows[0] ?? null;
  } catch (error) {
    console.error('Database profile update failed:', error);
    throw new Error('Unable to update user profile.', { cause: error });
  }
}

export async function listAllProfiles() {
  try {
    return await db
      .select()
      .from(profiles)
      .orderBy(desc(profiles.createdAt));
  } catch (error) {
    console.error('Database profile list failed:', error);
    throw new Error('Unable to load user profiles.', { cause: error });
  }
}

export async function updateUserRole(uid: string, role: 'admin' | 'moderator' | 'member') {
  try {
    const rows = await db
      .update(profiles)
      .set({ role, updatedAt: new Date() })
      .where(eq(profiles.uid, uid))
      .returning();
    return rows[0] ?? null;
  } catch (error) {
    console.error('Database role update failed:', error);
    throw new Error('Unable to update user role.', { cause: error });
  }
}

export async function writeAuditLog(entry: {
  actorUid?: string | null;
  actorEmail?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  status?: 'success' | 'rejected' | 'error';
  details?: Record<string, unknown> | null;
  ipAddress?: string | null;
}) {
  try {
    await db.insert(auditLogs).values({
      actorUid: entry.actorUid ?? null,
      actorEmail: entry.actorEmail ?? null,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId ?? null,
      status: entry.status ?? 'success',
      details: entry.details ?? null,
      ipAddress: entry.ipAddress ?? null,
    });
  } catch (error) {
    console.error('Failed to write audit log:', error);
  }
}

export async function listAuditLogs(limit = 100) {
  try {
    const safeLimit = Math.min(Math.max(limit, 1), 250);
    return await db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(safeLimit);
  } catch (error) {
    console.error('Database audit log query failed:', error);
    throw new Error('Unable to load audit logs.', { cause: error });
  }
}
