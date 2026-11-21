/**
 * Satu pg.Pool untuk seluruh proses (.clinerules §1).
 * ---------------------------------------------------------------------------
 * - Tidak ada pool kedua di modul lain.
 * - `max` dibatasi <= 20 (roadmap Fase 1).
 * - Tidak pernah melog DATABASE_URL.
 */
import { Pool } from 'pg';

import { loadEnv, type AppEnv } from '../../config/env.js';
import type { Logger } from '../logger.js';

export interface PoolBundle {
  readonly pool: Pool;
  readonly env: AppEnv;
  /** Tutup pool; aman dipanggil berulang. */
  close(): Promise<void>;
}

/** Subset pg.Pool yang dipakai aplikasi (memudahkan fake di test). */
export type QueryablePool = Pick<Pool, 'query' | 'connect' | 'end'>;

export function createPool(options?: {
  env?: AppEnv;
  logger?: Logger;
}): PoolBundle {
  const env = options?.env ?? loadEnv();
  const logger = options?.logger;

  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: env.DB_POOL_MAX,
    connectionTimeoutMillis: env.DB_CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: 30_000,
    application_name: 'royalnet-backend',
  });

  // Wajib: tanpa handler ini, error pada klien idle mematikan proses.
  pool.on('error', (error: Error) => {
    logger?.error({ msg: 'pg_pool_idle_error', error: error.message });
  });

  let closed = false;
  return {
    pool,
    env,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      await pool.end();
    },
  };
}

/**
 * Cek konektivitas DB dengan batas waktu (untuk /health/ready).
 * Tidak melempar: mengembalikan status agar route bisa memilih 200/503.
 */
export async function checkDatabase(
  pool: Pick<Pool, 'query'>,
  timeoutMs = 2000,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs);
    });
    await Promise.race([pool.query('SELECT 1'), timeout]);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'unknown database error',
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
