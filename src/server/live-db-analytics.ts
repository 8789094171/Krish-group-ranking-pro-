import { createPool } from '../db/index.ts';

export interface TableStorageSnapshot {
  tableName: string;
  rowCount: number;
  sizeBytes: number;
}

export interface LiveDatabaseAnalytics {
  refreshedAt: string;
  queryDurationMs: number;
  boundaries: {
    utcNow: string;
    utcDayStart: string;
    utcMonthStart: string;
    scoreDateUtc: string;
    scoreMonthUtc: string;
  };
  groups: {
    totalRegisteredGroups: number;
    totalActiveGroups: number;
    inactiveGroups: number;
    totalGroupMembers: number;
    activeGroupMembers: number;
    observedGroupMemberRows: number;
    uniqueHumanGroupMembers: number;
  };
  users: {
    totalUniqueUsers: number;
    totalBotInteractedUsers: number;
    dmEligibleUsers: number;
    totalWebProfiles: number;
    dailyActiveUsers: number;
    dailyActiveGroupSenders: number;
    monthlyActiveUsers: number;
    monthlyActiveGroupSenders: number;
  };
  activity: {
    totalMessagesTracked: number;
    acceptedRankingMessages: number;
    filteredMessages: number;
    dailyMessagesTracked: number;
    monthlyMessagesTracked: number;
    totalRankingActivityRecords: number;
    rankingSnapshotsCount: number;
    totalRankingPoints: number;
    totalXp: number;
  };
  storage: {
    provider: string;
    pgStorageSupported: boolean;
    pgDatabaseBytes: number | null;
    pgDatabasePretty: string | null;
    pgTablesBytes: number | null;
    pgTablesPretty: string | null;
    pgTableCount: number;
    totalStoredDatabaseRecords: number;
    topTables: TableStorageSnapshot[];
    pgStorageNote: string;
    firestoreStorageSupported: boolean;
    firestoreStorageNote: string;
  };
}

function toInt(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function toNum(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return 'Unavailable';
  }
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

/**
 * Computes strictly real, deduplicated, UTC-bounded live database statistics
 * directly from Cloud SQL PostgreSQL. Never estimates or fabricates numbers.
 */
export async function fetchLiveDatabaseAnalytics(): Promise<LiveDatabaseAnalytics> {
  const startedAt = Date.now();
  const pool = createPool();

  const [coreResult, usersAndActivityResult, storageSizeResult, exactTablesResult] = await Promise.all([
    pool.query(`
      SELECT
        (SELECT count(*)::int FROM groups) AS total_registered_groups,
        (SELECT count(*) filter (where is_active = true)::int FROM groups) AS total_active_groups,
        (SELECT coalesce(sum(member_count), 0)::bigint FROM groups) AS total_group_members,
        (SELECT coalesce(sum(member_count) filter (where is_active = true), 0)::bigint FROM groups) AS active_group_members,
        (SELECT count(*)::int FROM group_members) AS observed_group_member_rows,
        (SELECT count(distinct telegram_user_id)::int FROM group_members WHERE is_bot = false AND telegram_user_id <> '') AS unique_human_group_members,
        (SELECT coalesce(sum(all_time_score), 0)::numeric(14, 2) FROM groups) AS total_ranking_points,
        (SELECT coalesce(sum(xp), 0)::bigint FROM groups) AS total_xp,
        (SELECT count(*)::int FROM profiles) AS total_web_profiles,
        (SELECT count(*)::int FROM ranking_snapshots) AS ranking_snapshots_count,
        to_char(timezone('UTC', NOW()), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS utc_now_iso,
        to_char(date_trunc('day', timezone('UTC', NOW())), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS utc_day_start_iso,
        to_char(date_trunc('month', timezone('UTC', NOW())), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS utc_month_start_iso
    `),
    pool.query(`
      WITH bounds AS (
        SELECT
          (date_trunc('day', timezone('UTC', NOW())) AT TIME ZONE 'UTC') AS day_start,
          (date_trunc('month', timezone('UTC', NOW())) AT TIME ZONE 'UTC') AS month_start
      )
      SELECT
        (SELECT count(*)::int FROM (
          SELECT telegram_user_id FROM group_members WHERE is_bot = false AND telegram_user_id IS NOT NULL AND telegram_user_id <> ''
          UNION
          SELECT telegram_user_id FROM telegram_users WHERE telegram_user_id IS NOT NULL AND telegram_user_id <> ''
          UNION
          SELECT telegram_user_id FROM bot_users WHERE telegram_user_id IS NOT NULL AND telegram_user_id <> ''
          UNION
          SELECT telegram_user_id FROM tg_user_profiles WHERE telegram_user_id IS NOT NULL AND telegram_user_id <> ''
          UNION
          SELECT telegram_user_id FROM group_user_stats WHERE telegram_user_id IS NOT NULL AND telegram_user_id <> ''
          UNION
          SELECT telegram_user_id FROM profiles WHERE telegram_user_id IS NOT NULL AND telegram_user_id <> ''
        ) uniq_u) AS total_unique_users,
        (SELECT count(*)::int FROM (
          SELECT telegram_user_id FROM telegram_users WHERE telegram_user_id IS NOT NULL AND telegram_user_id <> ''
          UNION
          SELECT telegram_user_id FROM bot_users WHERE telegram_user_id IS NOT NULL AND telegram_user_id <> ''
          UNION
          SELECT telegram_user_id FROM tg_user_profiles WHERE telegram_user_id IS NOT NULL AND telegram_user_id <> ''
        ) bot_u) AS total_bot_interacted_users,
        (SELECT count(*) filter (where can_receive_dm = true and is_blocked = false)::int FROM telegram_users) AS dm_eligible_users,
        (SELECT count(*)::int FROM (
          SELECT gm.telegram_user_id AS uk
          FROM group_members gm, bounds b
          WHERE gm.is_bot = false AND gm.telegram_user_id <> '' AND gm.last_seen_at >= b.day_start
          UNION
          SELECT tu.telegram_user_id AS uk
          FROM telegram_users tu, bounds b
          WHERE tu.telegram_user_id <> '' AND tu.last_interaction_at >= b.day_start
          UNION
          SELECT bu.telegram_user_id AS uk
          FROM bot_users bu, bounds b
          WHERE bu.telegram_user_id <> '' AND bu.last_interaction_at >= b.day_start
          UNION
          SELECT gus.telegram_user_id AS uk
          FROM group_user_stats gus, bounds b
          WHERE gus.telegram_user_id <> '' AND gus.last_active_at >= b.day_start
        ) dau_u) AS daily_active_users,
        (SELECT count(*)::int FROM (
          SELECT gm.telegram_user_id AS uk
          FROM group_members gm, bounds b
          WHERE gm.is_bot = false AND gm.telegram_user_id <> '' AND gm.last_seen_at >= b.month_start
          UNION
          SELECT tu.telegram_user_id AS uk
          FROM telegram_users tu, bounds b
          WHERE tu.telegram_user_id <> '' AND tu.last_interaction_at >= b.month_start
          UNION
          SELECT bu.telegram_user_id AS uk
          FROM bot_users bu, bounds b
          WHERE bu.telegram_user_id <> '' AND bu.last_interaction_at >= b.month_start
          UNION
          SELECT gus.telegram_user_id AS uk
          FROM group_user_stats gus, bounds b
          WHERE gus.telegram_user_id <> '' AND gus.last_active_at >= b.month_start
        ) mau_u) AS monthly_active_users,
        (SELECT count(distinct ae.actor_hash)::int FROM activity_events ae, bounds b WHERE ae.event_timestamp >= b.day_start) AS daily_active_group_senders,
        (SELECT count(distinct ae.actor_hash)::int FROM activity_events ae, bounds b WHERE ae.event_timestamp >= b.month_start) AS monthly_active_group_senders,
        (SELECT count(*) filter (where ae.event_type = 'message')::int FROM activity_events ae) AS total_messages_tracked,
        (SELECT count(*) filter (where ae.event_type = 'message' and ae.is_accepted = true)::int FROM activity_events ae) AS accepted_ranking_messages,
        (SELECT count(*) filter (where ae.event_type = 'message' and ae.is_accepted = false)::int FROM activity_events ae) AS filtered_messages,
        (SELECT count(*) filter (where ae.event_type = 'message' and ae.event_timestamp >= b.day_start)::int FROM activity_events ae, bounds b) AS daily_messages_tracked,
        (SELECT count(*) filter (where ae.event_type = 'message' and ae.event_timestamp >= b.month_start)::int FROM activity_events ae, bounds b) AS monthly_messages_tracked,
        (SELECT count(*)::int FROM activity_events) AS total_ranking_activity_records
    `),
    pool
      .query(`
        SELECT
          pg_database_size(current_database())::bigint AS db_bytes,
          pg_size_pretty(pg_database_size(current_database())) AS db_pretty
      `)
      .catch(() => null),
    pool.query(`
      SELECT
        table_name,
        (xpath('/row/cnt/text()', xml_count))[1]::text::int AS row_count,
        pg_total_relation_size(format('%I.%I', table_schema, table_name)::regclass)::bigint AS table_bytes
      FROM (
        SELECT
          table_schema,
          table_name,
          query_to_xml(format('SELECT count(*) AS cnt FROM %I.%I', table_schema, table_name), false, true, '') AS xml_count
        FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ) t
      ORDER BY row_count DESC, table_name ASC
    `),
  ]);

  const core = coreResult.rows[0] ?? {};
  const ua = usersAndActivityResult.rows[0] ?? {};
  const storageRow = storageSizeResult?.rows?.[0] ?? null;

  const tableRows: TableStorageSnapshot[] = exactTablesResult.rows.map((r) => ({
    tableName: String(r.table_name),
    rowCount: toInt(r.row_count),
    sizeBytes: toNum(r.table_bytes),
  }));

  const totalStoredDatabaseRecords = tableRows.reduce((sum, t) => sum + t.rowCount, 0);
  const pgTablesBytes = tableRows.reduce((sum, t) => sum + t.sizeBytes, 0);
  const pgDatabaseBytes = storageRow ? toNum(storageRow.db_bytes) : null;
  const pgStorageSupported = pgDatabaseBytes !== null && pgDatabaseBytes > 0;

  const totalRegisteredGroups = toInt(core.total_registered_groups);
  const totalActiveGroups = toInt(core.total_active_groups);

  const utcNow = typeof core.utc_now_iso === 'string' ? core.utc_now_iso : new Date().toISOString();
  const utcDayStart =
    typeof core.utc_day_start_iso === 'string'
      ? core.utc_day_start_iso
      : `${utcNow.slice(0, 10)}T00:00:00Z`;
  const utcMonthStart =
    typeof core.utc_month_start_iso === 'string'
      ? core.utc_month_start_iso
      : `${utcNow.slice(0, 7)}-01T00:00:00Z`;

  return {
    refreshedAt: new Date().toISOString(),
    queryDurationMs: Date.now() - startedAt,
    boundaries: {
      utcNow,
      utcDayStart,
      utcMonthStart,
      scoreDateUtc: utcDayStart.slice(0, 10),
      scoreMonthUtc: utcMonthStart.slice(0, 7),
    },
    groups: {
      totalRegisteredGroups,
      totalActiveGroups,
      inactiveGroups: Math.max(0, totalRegisteredGroups - totalActiveGroups),
      totalGroupMembers: toInt(core.total_group_members),
      activeGroupMembers: toInt(core.active_group_members),
      observedGroupMemberRows: toInt(core.observed_group_member_rows),
      uniqueHumanGroupMembers: toInt(core.unique_human_group_members),
    },
    users: {
      totalUniqueUsers: toInt(ua.total_unique_users),
      totalBotInteractedUsers: toInt(ua.total_bot_interacted_users),
      dmEligibleUsers: toInt(ua.dm_eligible_users),
      totalWebProfiles: toInt(core.total_web_profiles),
      dailyActiveUsers: toInt(ua.daily_active_users),
      dailyActiveGroupSenders: toInt(ua.daily_active_group_senders),
      monthlyActiveUsers: toInt(ua.monthly_active_users),
      monthlyActiveGroupSenders: toInt(ua.monthly_active_group_senders),
    },
    activity: {
      totalMessagesTracked: toInt(ua.total_messages_tracked),
      acceptedRankingMessages: toInt(ua.accepted_ranking_messages),
      filteredMessages: toInt(ua.filtered_messages),
      dailyMessagesTracked: toInt(ua.daily_messages_tracked),
      monthlyMessagesTracked: toInt(ua.monthly_messages_tracked),
      totalRankingActivityRecords: toInt(ua.total_ranking_activity_records),
      rankingSnapshotsCount: toInt(core.ranking_snapshots_count),
      totalRankingPoints: toNum(core.total_ranking_points),
      totalXp: toInt(core.total_xp),
    },
    storage: {
      provider: 'Google Cloud SQL (PostgreSQL)',
      pgStorageSupported,
      pgDatabaseBytes,
      pgDatabasePretty: pgStorageSupported ? formatBytes(pgDatabaseBytes) : null,
      pgTablesBytes,
      pgTablesPretty: formatBytes(pgTablesBytes),
      pgTableCount: tableRows.length,
      totalStoredDatabaseRecords,
      topTables: tableRows.slice(0, 8),
      pgStorageNote: pgStorageSupported
        ? 'Exact database bytes read via pg_database_size() and pg_total_relation_size(); percentages are intentionally omitted unless a fixed disk quota is provisioned.'
        : 'PostgreSQL byte size query not permitted for current database role; exact row counts are still verified.',
      firestoreStorageSupported: false,
      firestoreStorageNote:
        'Firebase Firestore does not expose storage byte size via Web/Admin SDK; live verified_groups document count is queried directly on the dashboard.',
    },
  };
}
