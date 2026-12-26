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
  {
    id: '007_group_link_system',
    version: '5.2.0',
    description: 'Additive group link management tables: group_links, invite_tracking, invite_statistics, referral_points, link_activity_logs.',
  },
  {
    id: '008_photo_studio_pro',
    version: '5.3.0',
    description: 'Additive Photo Studio Pro tables: photo_studio_sessions, photo_favorites, photo_search_history, group_photo_configs, photo_studio_admin_settings.',
  },
  {
    id: '009_federation_and_group_files',
    version: '5.4.0',
    description: 'Additive Federation & Legal Media Index tables: federations, federation_members, federation_admins, federation_bans, group_files.',
  },
  {
    id: '010_advanced_protection_system',
    version: '5.5.0',
    description: 'Advanced Group Protection System config persistence across system_settings, group_settings, group_message_policies, tg_group_security_config, group_keywords, group_approvals, and moderation_logs.',
  },
  {
    id: '011_krish_security_pro',
    version: '5.6.0',
    description: 'Additive KRISH SECURITY PRO tables: group_security_pro_configs, group_force_sub_channels, group_recurring_messages, and group_pending_captchas.',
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
        settingValue: { records: next, latestVersion: '5.6.0' },
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: systemSettings.settingKey,
        set: {
          settingValue: { records: next, latestVersion: '5.6.0' },
          updatedAt: new Date(),
        },
      })
      .catch(() => {});
  }

  return next;
}
