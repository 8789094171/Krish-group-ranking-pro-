import { desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { featureRequests, profiles, releases } from '../db/schema.ts';
import { writeAuditLog } from '../db/users.ts';
import { createNotification } from './platform.ts';

export const VALID_REQUEST_TYPES = ['feature', 'bug', 'improvement'] as const;
export type FeatureRequestType = (typeof VALID_REQUEST_TYPES)[number];

export const VALID_REQUEST_STATUSES = [
  'submitted',
  'under_review',
  'planned',
  'in_development',
  'testing',
  'released',
  'rejected',
] as const;
export type FeatureRequestStatus = (typeof VALID_REQUEST_STATUSES)[number];

export const VALID_RELEASE_TYPES = ['major', 'minor', 'patch', 'maintenance'] as const;
export type ReleaseType = (typeof VALID_RELEASE_TYPES)[number];

export async function listPublishedReleases(includeUnpublished = false) {
  const rows = includeUnpublished
    ? await db.select().from(releases).orderBy(desc(releases.publishedAt))
    : await db
        .select()
        .from(releases)
        .where(eq(releases.isPublished, true))
        .orderBy(desc(releases.publishedAt));

  return rows.map((r) => ({
    id: r.id,
    version: r.version,
    title: r.title,
    summary: r.summary,
    releaseType: r.releaseType as ReleaseType,
    changelogItems: Array.isArray(r.changelogItems)
      ? (r.changelogItems as string[]).map(String)
      : [],
    isPublished: r.isPublished,
    isMaintenanceNotice: r.isMaintenanceNotice,
    publishedAt: r.publishedAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function listFeatureRequests(options?: {
  status?: string;
  requestType?: string;
  limit?: number;
}) {
  const limit = Math.min(Math.max(options?.limit ?? 100, 1), 200);
  const allRows = await db
    .select()
    .from(featureRequests)
    .orderBy(desc(featureRequests.votesCount), desc(featureRequests.createdAt))
    .limit(limit);

  const filtered = allRows.filter((r) => {
    if (options?.status && options.status !== 'all' && r.status !== options.status) return false;
    if (
      options?.requestType &&
      options.requestType !== 'all' &&
      r.requestType !== options.requestType
    ) {
      return false;
    }
    return true;
  });

  return filtered.map((r) => ({
    id: r.id,
    requestType: r.requestType as FeatureRequestType,
    title: r.title,
    description: r.description,
    status: r.status as FeatureRequestStatus,
    priority: r.priority,
    votesCount: r.votesCount,
    submitterEmail: r.submitterEmail,
    submitterTelegramUsername: r.submitterTelegramUsername,
    adminNotes: r.adminNotes,
    targetVersion: r.targetVersion,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function createFeatureRequest(params: {
  requestType?: string;
  title: string;
  description: string;
  priority?: string;
  submitterUid?: string | null;
  submitterEmail?: string | null;
  submitterTelegramId?: string | null;
  submitterTelegramUsername?: string | null;
}) {
  const requestType: FeatureRequestType = VALID_REQUEST_TYPES.includes(
    params.requestType as FeatureRequestType
  )
    ? (params.requestType as FeatureRequestType)
    : 'feature';
  const priority =
    params.priority === 'high' || params.priority === 'low' ? params.priority : 'normal';

  const cleanTitle = params.title.trim().slice(0, 140);
  const cleanDescription = params.description.trim().slice(0, 2000);
  if (cleanTitle.length < 4 || cleanDescription.length < 6) {
    throw new Error('Please provide a title (4+ chars) and description (6+ chars).');
  }

  const safeUid =
    params.submitterUid && params.submitterUid.trim() ? params.submitterUid.trim() : null;

  const [inserted] = await db
    .insert(featureRequests)
    .values({
      requestType,
      title: cleanTitle,
      description: cleanDescription,
      status: 'submitted',
      priority,
      votesCount: 1,
      submitterUid: safeUid,
      submitterEmail: params.submitterEmail ?? null,
      submitterTelegramId: params.submitterTelegramId ?? null,
      submitterTelegramUsername: params.submitterTelegramUsername ?? null,
    })
    .returning();

  await writeAuditLog({
    actorUid: safeUid,
    actorEmail: params.submitterEmail ?? null,
    action: 'feature_request_submitted',
    targetType: 'feature_request',
    targetId: String(inserted.id),
    status: 'success',
    details: { requestType, title: cleanTitle },
  });

  return inserted;
}

export async function upvoteFeatureRequest(requestId: number) {
  const [updated] = await db
    .update(featureRequests)
    .set({
      votesCount: sql`${featureRequests.votesCount} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(featureRequests.id, requestId))
    .returning();
  return updated ?? null;
}

export async function updateFeatureRequestAdmin(params: {
  requestId: number;
  status?: string;
  priority?: string;
  adminNotes?: string;
  targetVersion?: string;
  actorUid: string;
  actorEmail: string;
}) {
  const status =
    params.status && VALID_REQUEST_STATUSES.includes(params.status as FeatureRequestStatus)
      ? params.status
      : undefined;
  const priority =
    params.priority === 'low' || params.priority === 'normal' || params.priority === 'high'
      ? params.priority
      : undefined;

  const [updated] = await db
    .update(featureRequests)
    .set({
      ...(status ? { status } : {}),
      ...(priority ? { priority } : {}),
      ...(typeof params.adminNotes === 'string'
        ? { adminNotes: params.adminNotes.trim().slice(0, 1000) || null }
        : {}),
      ...(typeof params.targetVersion === 'string'
        ? { targetVersion: params.targetVersion.trim().slice(0, 32) || null }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(featureRequests.id, params.requestId))
    .returning();

  if (!updated) return null;

  await writeAuditLog({
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    action: 'feature_request_updated',
    targetType: 'feature_request',
    targetId: String(updated.id),
    status: 'success',
    details: { status: updated.status, targetVersion: updated.targetVersion },
  });

  if (updated.submitterUid && status) {
    await createNotification({
      userUid: updated.submitterUid,
      type: 'system',
      title: `Update on Request #${updated.id}: ${status.replace('_', ' ')}`,
      message: `"${updated.title}" is now marked as ${status.replace('_', ' ')}.`,
      linkPath: '/updates',
    });
  }

  return updated;
}

export async function publishPlatformRelease(params: {
  version: string;
  title: string;
  summary: string;
  releaseType?: string;
  changelogItems: string[];
  isPublished?: boolean;
  isMaintenanceNotice?: boolean;
  notifyUsers?: boolean;
  actorUid: string;
  actorEmail: string;
}) {
  const cleanVersion = params.version.trim().replace(/^v/i, '').slice(0, 32);
  if (!/^\d+\.\d+\.\d+([.-][a-zA-Z0-9]+)?$/.test(cleanVersion)) {
    throw new Error('Version must follow semantic versioning (e.g. 3.1.0).');
  }
  const cleanTitle = params.title.trim().slice(0, 140);
  const cleanSummary = params.summary.trim().slice(0, 1200);
  const items = params.changelogItems
    .map((s) => s.trim().slice(0, 300))
    .filter(Boolean)
    .slice(0, 25);

  if (!cleanTitle || !cleanSummary || items.length === 0) {
    throw new Error('Release title, summary, and at least one changelog item are required.');
  }

  const releaseType: ReleaseType = VALID_RELEASE_TYPES.includes(
    params.releaseType as ReleaseType
  )
    ? (params.releaseType as ReleaseType)
    : 'minor';
  const isPublished = params.isPublished ?? true;
  const isMaintenanceNotice = Boolean(params.isMaintenanceNotice);
  const now = new Date();

  const [saved] = await db
    .insert(releases)
    .values({
      version: cleanVersion,
      title: cleanTitle,
      summary: cleanSummary,
      releaseType,
      changelogItems: items,
      isPublished,
      isMaintenanceNotice,
      publishedByUid: params.actorUid,
      publishedAt: now,
    })
    .onConflictDoUpdate({
      target: releases.version,
      set: {
        title: cleanTitle,
        summary: cleanSummary,
        releaseType,
        changelogItems: items,
        isPublished,
        isMaintenanceNotice,
        publishedByUid: params.actorUid,
        updatedAt: now,
      },
    })
    .returning();

  await writeAuditLog({
    actorUid: params.actorUid,
    actorEmail: params.actorEmail,
    action: 'platform_release_published',
    targetType: 'release',
    targetId: saved.version,
    status: 'success',
    details: { title: cleanTitle, releaseType, isPublished, isMaintenanceNotice },
  });

  if (isPublished && params.notifyUsers) {
    const allUsers = await db.select({ uid: profiles.uid }).from(profiles);
    for (const u of allUsers) {
      await createNotification({
        userUid: u.uid,
        type: 'system',
        title: isMaintenanceNotice
          ? `Maintenance Announcement (v${saved.version})`
          : `New Release v${saved.version}: ${cleanTitle}`,
        message: cleanSummary.slice(0, 300),
        linkPath: '/updates',
      });
    }
  }

  return saved;
}
