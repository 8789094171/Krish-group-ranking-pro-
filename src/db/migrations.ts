/**
 * KRISH GROUP RANKING PRO — Idempotent Database Migration Ledger
 * Tracks non-destructive schema evolutions via PostgreSQL system_settings
 * without ever dropping, resetting, or overwriting existing user/group records.
 */

import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { systemSettings } from './schema.ts';

export interface MigrationRecord {
  id: string;
  version: string;
  description: string;
  appliedAt: string;
  nonDestructive: true;
}

const MIGRATION_KEY = 'krish_schema_migrations_ledger';

export const PLATFORM_MIGRATIONS: ReadonlyArray<{ id: string; version: string; description: string }> = [
  {
    id: '001_baseline_ranking_and_groups',
    version: '1.0.0',
    description: 'Initial profiles, groups, channels, activity_events, score_rules, daily/weekly/monthly_scores.',
  },
  {
    id: '002_broadcast_and_clones',
    version: '3.0.0',
    description: 'Broadcast jobs/recipients/logs, connected_bots multi-bot clones, releases, feature_requests.',
  },
  {
    id: '003_music_video_stickers_stars',
    version: '3.2.0',
    description: 'Music studio/VC tables, video center, sticker packs, auto_delete_rules/queue, Telegram Stars.',
  },
  {
    id: '004_tag_system_and_free_permissions',
    version: '4.0.0',
    description: 'Group members, tag_tasks, tag_opt_outs, group_free_permissions, group_free_logs, whispers.',
  },
  {
    id: '005_message_control_center_and_auto_mod',
    version: '5.0.0',
    description: 'Additive tables: retained_messages, group_message_policies, group_keywords, moderation_logs.',
  },
  {
    id: '006_command_antiflood_security',
    version: '5.1.0',
    description: 'Additive command anti-flood security tables: group_flood_configs, command_flood_windows, command_flood_blocks, command_flood_events.',
  },
];

export async function getMigrationLedger(): Promise<MigrationRecord[]> {
  try {
    const [row] = await db
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, MIGRATION_KEY))
      .limit(1);
    const val = row?.settingValue as { records?: MigrationRecord[] } | undefined;
    return Array.isArray(val?.records) ? val.records : [];
  } catch {
    return [];
  }
}

export async function recordPendingMigrations(): Promise<MigrationRecord[]> {
  const existing = await getMigrationLedger();
  const seen = new Set(existing.map((r) => r.id));
  const now = new Date().toISOString();
  const next = [...existing];
  let changed = false;

  for (const mig of PLATFORM_MIGRATIONS) {
    if (!seen.has(mig.id)) {
      next.push({
        id: mig.id,
        version: mig.version,
        description: mig.description,
        appliedAt: now,
        nonDestructive: true,
      });
      changed = true;
    }
  }

  if (changed) {
    await db
      .insert(systemSettings)
      .values({
        settingKey: MIGRATION_KEY,
        settingValue: { records: next, latestVersion: '5.1.0' },
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: systemSettings.settingKey,
        set: {
          settingValue: { records: next, latestVersion: '5.1.0' },
          updatedAt: new Date(),
        },
      })
      .catch(() => {});
  }

  return next;
}
