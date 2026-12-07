import crypto from 'node:crypto';
import type { Redis } from 'ioredis';
import { redis } from '../config/redis';
import { createLogger } from './logger';

const log = createLogger('cron-lock');

/**
 * Distributed lock for cron jobs.
 *
 * Why this exists: `ecosystem.config.cjs` runs the API and the worker as two
 * separate PM2 processes, and `server.ts` registers both crons on the API. That
 * is safe while the API runs as a single instance, but the moment it is scaled
 * to `instances: 2` (or a second API process is added for redundancy) every
 * process fires the same schedule — two isolir runs, two billing runs, two sets
 * of MikroTik jobs.
 *
 * `withCronLock` uses Redis `SET key token NX PX ttl`, so exactly one process
 * wins a given schedule tick. The others return `null` immediately and do
 * nothing. Releasing is done with a Lua script that only deletes the key when it
 * still holds *our* token, so a slow run that overruns its TTL cannot delete the
 * lock a newer run has already acquired.
 *
 * Failure policy: when Redis is unreachable the lock cannot be acquired. Rather
 * than silently skipping the job (which would stop isolir/billing entirely on a
 * laptop with no Redis), we log a warning and run the job anyway — the same
 * "degrade gracefully" contract the rest of the app uses. In that case the
 * guard falls back to the previous behaviour, which is correct for the single
 * instance deployment the app ships with.
 */
export async function withCronLock<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
  client: Redis = redis,
): Promise<T | null> {
  const lockKey = `cron:lock:${key}`;
  const token = crypto.randomUUID();

  let acquired = false;
  try {
    const result = await client.set(lockKey, token, 'PX', ttlMs, 'NX');
    acquired = result === 'OK';
  } catch (err) {
    // Redis down: run without the lock so single-instance deployments keep working.
    log.warn('Redis tidak tersedia untuk kunci; menjalankan tugas tanpa kunci', {
      key,
      error: err instanceof Error ? err.message : String(err),
    });
    return fn();
  }

  if (!acquired) {
    log.info('Tugas sedang berjalan di proses lain, dilewati', { key });
    return null;
  }

  try {
    return await fn();
  } finally {
    // Only the owner may release. KEYS[1] = lockKey, ARGV[1] = token.
    await client
      .eval(
        'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
        1,
        lockKey,
        token,
      )
      .catch(() => undefined);
  }
}
