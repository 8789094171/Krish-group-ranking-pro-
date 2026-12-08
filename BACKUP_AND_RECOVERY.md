# KRISH GROUP RANKING PRO — Backup, Migration & Recovery Plan

This document records the preserved production data, backup snapshots, additive database migrations, and disaster recovery procedures for **KRISH GROUP RANKING PRO**.

---

## 1. Preserved Production Infrastructure (Non-Destructive Guarantee)

No existing Firebase Authentication users, Firestore collections, Cloud SQL PostgreSQL tables, or historical user/group records were deleted or reset during the rebuild:

- **Firebase Project ID**: `phonic-insight-401dl`
- **Firestore Database ID**: `ai-studio-31e07881-227c-437c-aa01-6b1c6e138fa3`
- **Cloud SQL PostgreSQL**: Preserved intact with strictly additive schema evolution (`CREATE TABLE IF NOT EXISTS ...` / additive Drizzle schema extensions).
- **Telegram Bot**: `@cchatfightbot` token and live group/member ranking history preserved.

---

## 2. Source-Code Snapshots Taken Before Rebuild

1. **`/backups/pre-rebuild-snapshot/`** — Initial baseline source and configuration snapshot.
2. **`/backups/v5-pre-advanced-rebuild/`** — Full pre-advanced-rebuild snapshot containing:
   - `bot-commands.ts`
   - `bot-registry.ts`
   - `drizzle.config.ts`
   - `firebase-blueprint.json`
   - `firestore.rules`
   - `index.ts`
   - `message-tools.ts`
   - `package.json`
   - `ranking.ts`
   - `schema.ts`

---

## 3. Additive Database Migration Ledger

All schema milestones and Message Control Center / Auto Moderation tables are tracked by `/src/db/migrations.ts` (`PLATFORM_MIGRATIONS`) and recorded non-destructively on startup via `recordPendingMigrations()`:

| Migration ID | Version | Non-Destructive | Scope |
| :--- | :--- | :--- | :--- |
| `001_baseline_ranking_and_groups` | `1.0.0` | `true` | Initial profiles, groups, channels, `activity_events`, `score_rules`, daily/weekly/monthly scores |
| `002_broadcast_and_clones` | `3.0.0` | `true` | Broadcast jobs/recipients/logs, `connected_bots` multi-bot clones, releases, feature requests |
| `003_music_video_stickers_stars` | `3.2.0` | `true` | Music studio/VC tables, video center, sticker packs, `auto_delete_rules`/`auto_delete_queue`, Telegram Stars |
| `004_tag_system_and_free_permissions` | `4.0.0` | `true` | Group members, `tag_tasks`, `tag_opt_outs`, `group_free_permissions`, `group_free_logs`, `whispers` |
| `005_message_control_center_and_auto_mod` | `5.0.0` | `true` | `retained_messages`, `group_message_policies`, `group_keywords`, `moderation_logs` |

To inspect recorded migrations via SQL:
```sql
SELECT id, version, non_destructive, applied_at FROM schema_migrations ORDER BY id;
```

---

## 4. Full Backup Export & Recovery Procedures

### A. Export Live PostgreSQL JSON Backup (Admin API)
Authenticated admins (`role = 'admin'` or `'super_admin'`) can export a sanitized JSON backup of groups, channels, rules, rankings, policies, keywords, and moderation logs at any time:
```bash
curl -H "Authorization: Bearer <FIREBASE_ADMIN_ID_TOKEN>" \
  https://<your-domain>/api/admin/backup \
  -o krish-backup-$(date +%F).json
```
Or via Telegram bot (authorized platform admins only): `/backup`.

### B. Raw PostgreSQL `pg_dump` / Restore
```bash
# Export full SQL dump
pg_dump -h "$SQL_HOST" -U "$SQL_USER" -d "$SQL_DB_NAME" -F c -f krish_pro_backup.dump

# Restore to target Cloud SQL / PostgreSQL instance
pg_restore -h "$SQL_HOST" -U "$SQL_USER" -d "$SQL_DB_NAME" --no-owner --clean krish_pro_backup.dump
```

### C. Firestore Rules & Index Recovery
Deploy preserved security rules from `/firestore.rules` using the Firebase CLI or AI Studio `deploy_firebase` workflow.

### D. Code Rollback
If an issue occurs in any rebuilt module, the original files from `/backups/v5-pre-advanced-rebuild/` remain untouched on disk for targeted file-level inspection and diff comparison.
