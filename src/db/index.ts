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
  '57014', // query_canceled / statement timeout
  '53300', // too_many_connections
  '40001', // serialization_failure
  '40P01', // deadlock_detected
  '08000', // connection_exception
  '08003', // connection_does_not_exist
  '08006', // connection_failure
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENOTFOUND',
  'ENOENT',
]);

export function isTransientPgError(err: unknown, depth = 0): boolean {
  if (!err || typeof err !== 'object' || depth > 5) return false;
  const e = err as { code?: unknown; errno?: unknown; message?: unknown; cause?: unknown };
  if (typeof e.code === 'string' && TRANSIENT_PG_ERROR_CODES.has(e.code)) {
    return true;
  }
  const msg = typeof e.message === 'string' ? e.message : '';
  if (
    /terminating connection due to administrator command|connection terminated|connection timeout|timeout expired|server closed the connection unexpectedly|client has encountered a connection error|is not queryable|Connection ended unexpectedly|remaining connection slots|too many clients|socket hang up|getaddrinfo|write EPIPE|read ECONNRESET|\bEPIPE\b|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOENT|no such file or directory/i.test(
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
      if (attempt > 1) {
        console.warn(
          `[SQL Pool] Transient connection error on attempt ${attempt}/${maxAttempts}; retrying in ${delayMs}ms`
        );
      }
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

    newPool.setMaxListeners(30);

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
            if (attempt > 1) {
              console.warn(
                `[SQL Pool] Query hit transient disconnect (${code}) on attempt ${attempt}/${maxAttempts}; retrying on fresh connection in ${delayMs}ms`
              );
            }
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
        }
      })();
    };

    global._postgresPool = newPool;
  }
  return global._postgresPool;
};

export const pool = createPool();

export const db = drizzle(pool, { schema });

export async function ensureDatabaseTables() {
  // Database tables are provisioned via migrations; DDL checks skipped to avoid permission restrictions.
}

