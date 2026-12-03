import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { sql } from 'drizzle-orm';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

const TRANSIENT_PG_ERROR_CODES = new Set([
  '57P01', // admin_shutdown (Cloud SQL scale-to-zero / maintenance)
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  '08000', // connection_exception
  '08003', // connection_does_not_exist
  '08006', // connection_failure
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'ECONNREFUSED',
]);

export function isTransientPgError(err: unknown, depth = 0): boolean {
  if (!err || typeof err !== 'object' || depth > 4) return false;
  const e = err as { code?: unknown; errno?: unknown; message?: unknown; cause?: unknown };
  if (typeof e.code === 'string' && TRANSIENT_PG_ERROR_CODES.has(e.code)) {
    return true;
  }
  const msg = typeof e.message === 'string' ? e.message : '';
  if (
    /terminating connection due to administrator command|connection terminated unexpectedly|server closed the connection unexpectedly|client has encountered a connection error|write EPIPE|\bEPIPE\b|ECONNRESET|ETIMEDOUT/i.test(
      msg
    )
  ) {
    return true;
  }
  if (e.cause && isTransientPgError(e.cause, depth + 1)) {
    return true;
  }
  return false;
}

export async function withDbRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (!isTransientPgError(err) || attempt === maxAttempts) {
        throw err;
      }
      const delayMs = attempt * 250;
      console.warn(
        `[SQL Pool] Transient connection error on attempt ${attempt}/${maxAttempts}; retrying in ${delayMs}ms`
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

export const createPool = () => {
  if (!global._postgresPool) {
    const newPool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 15000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 5000,
    });

    newPool.on('error', (err) => {
      const code = (err as { code?: string }).code ?? 'unknown';
      const message = err instanceof Error ? err.message : String(err);
      if (isTransientPgError(err)) {
        console.warn(
          `[SQL Pool] Idle connection recycled after server disconnect (code=${code}): ${message}`
        );
        return;
      }
      console.error(`[SQL Pool] Idle client error (code=${code}): ${message}`);
    });

    // Automatically retry Promise-based pool.query calls when Cloud SQL closes an idle socket (e.g. write EPIPE / ECONNRESET / 57P01)
    const rawQuery = newPool.query.bind(newPool) as (...args: unknown[]) => unknown;
    (newPool as unknown as { query: (...args: unknown[]) => unknown }).query = (
      ...args: unknown[]
    ) => {
      const lastArg = args[args.length - 1];
      if (typeof lastArg === 'function') {
        return rawQuery(...args);
      }
      return (async () => {
        const maxAttempts = 3;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            return await (rawQuery(...args) as Promise<unknown>);
          } catch (err) {
            if (!isTransientPgError(err) || attempt === maxAttempts) {
              throw err;
            }
            const code = (err as { code?: string }).code ?? 'transient';
            const delayMs = attempt * 200;
            console.warn(
              `[SQL Pool] Query hit transient disconnect (${code}) on attempt ${attempt}/${maxAttempts}; retrying on fresh connection in ${delayMs}ms`
            );
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
        }
      })();
    };

    global._postgresPool = newPool;
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });

export async function ensureDatabaseTables() {
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS group_approvals (
        id SERIAL PRIMARY KEY,
        group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        telegram_chat_id TEXT NOT NULL,
        telegram_user_id TEXT NOT NULL,
        username TEXT,
        first_name TEXT NOT NULL DEFAULT 'Member',
        is_approved BOOLEAN NOT NULL DEFAULT FALSE,
        approved_by_user_id TEXT,
        approved_by_username TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await db.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_group_approvals_group_user ON group_approvals(group_id, telegram_user_id);
    `);
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_group_approvals_group_status ON group_approvals(group_id, is_approved);
    `);
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_group_approvals_chat_user ON group_approvals(telegram_chat_id, telegram_user_id);
    `);

    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS group_bans (
        id SERIAL PRIMARY KEY,
        group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        telegram_chat_id TEXT NOT NULL,
        telegram_user_id TEXT NOT NULL,
        username TEXT,
        first_name TEXT NOT NULL DEFAULT 'Member',
        banned_by_user_id TEXT,
        reason TEXT NOT NULL DEFAULT 'Violation',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await db.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_group_bans_group_user ON group_bans(group_id, telegram_user_id);
    `);

    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS group_mutes (
        id SERIAL PRIMARY KEY,
        group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        telegram_chat_id TEXT NOT NULL,
        telegram_user_id TEXT NOT NULL,
        username TEXT,
        first_name TEXT NOT NULL DEFAULT 'Member',
        muted_by_user_id TEXT,
        reason TEXT NOT NULL DEFAULT 'Muted by admin',
        until_timestamp TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await db.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_group_mutes_group_user ON group_mutes(group_id, telegram_user_id);
    `);

    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS group_log_config (
        id SERIAL PRIMARY KEY,
        group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        telegram_chat_id TEXT NOT NULL UNIQUE,
        log_chat_id TEXT NOT NULL,
        is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        categories_json JSONB NOT NULL DEFAULT '["bans", "mutes", "kicks", "approvals", "reports", "filters"]'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    console.log('[Database] All group moderation and approval table schemas verified/created successfully.');
  } catch (err) {
    console.error('[Database] Failed to ensure database tables:', err);
  }
}

