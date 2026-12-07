import rateLimit, { type Options } from 'express-rate-limit';
import type { Request } from 'express';
import { redis } from '../config/redis';

/**
 * In-memory store for express-rate-limit.
 *
 * The app ships as a single API process (`ecosystem.config.cjs` → `billing-api`,
 * `instances: 1`), so the default memory store is sufficient and adds no Redis
 * dependency. The interface below matches `express-rate-limit`'s v7 store
 * contract, so swapping in `rate-limit-redis` later only means replacing this
 * object — no call site changes.
 *
 * The v7 contract is strict about the *shape* of the result: `increment` MUST
 * return `{ totalHits, resetTime }`. Returning `{ count, resetAt }` (the v6
 * naming) makes express-rate-limit log
 *   `ValidationError: totalHits value returned from the store must be a positive
 *    integer, got undefined`
 * and — worse — treat every request as a first hit, so the limiter silently
 * never blocks. That was the bug in the first version of this file; the shape
 * below is what the library actually reads.
 */
interface RateLimitRecord {
  /** Total requests in the current window — this is the name v7 reads. */
  totalHits: number;
  /** Absolute ms timestamp when the window resets. */
  resetTime: Date;
}

const buckets = new Map<string, { count: number; resetAt: number }>();

// Keep the map from growing without bound on a long-running process.
const SWEEP_INTERVAL_MS = 5 * 60_000;
const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of buckets) {
    if (entry.resetAt <= now) buckets.delete(key);
  }
}, SWEEP_INTERVAL_MS);
// Never keep the process alive just for the sweeper.
sweeper.unref();

function buildKey(req: Request, prefix: string): string {
  // `trust proxy` is enabled in app.ts, so `req.ip` honours X-Forwarded-For.
  return `${prefix}:${req.ip ?? 'unknown'}`;
}

function memoryStore(prefix: string, windowMs: number) {
  return {
    /**
     * Called once per request. `key` already includes the per-limiter prefix.
     * Returns the v7 shape: `totalHits` + `resetTime`.
     */
    increment: async (key: string): Promise<RateLimitRecord> => {
      const now = Date.now();
      const existing = buckets.get(key);

      if (!existing || existing.resetAt <= now) {
        const entry = { count: 1, resetAt: now + windowMs };
        buckets.set(key, entry);
        return { totalHits: entry.count, resetTime: new Date(entry.resetAt) };
      }

      existing.count += 1;
      return { totalHits: existing.count, resetTime: new Date(existing.resetAt) };
    },

    /** Called when `skipSuccessfulRequests` is on and the response succeeded. */
    decrement: async (key: string): Promise<void> => {
      const existing = buckets.get(key);
      if (existing && existing.resetAt > Date.now()) {
        existing.count = Math.max(0, existing.count - 1);
      }
    },

    /** Called by `limiter.resetKey()` — used by the tests to isolate cases. */
    resetKey: async (key: string): Promise<void> => {
      buckets.delete(key);
    },

    /** Called when the window expires without a request (keeps `resetTime` fresh). */
    resetAll: async (): Promise<void> => {
      buckets.clear();
    },

    // Exposed so a future `rate-limit-redis` swap has the same metadata handy.
    _prefix: prefix,
  };
}

/**
 * Drop every in-memory counter. Exposed so tests can start each case from a
 * clean slate; production code never needs it.
 */
export function resetRateLimitStore(): void {
  buckets.clear();
}

/**
 * `keyGenerator` without Redis: bucket per client IP (+ prefix), so each limiter
 * counts independently even though they share the same map.
 */
function keyGen(prefix: string) {
  return (req: Request): string => buildKey(req, prefix);
}

/**
 * Admin dashboard login.
 * 10 attempts / 15 min per IP. Protects against credential stuffing on
 * `/api/auth/login`.
 */
export const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: keyGen('auth:admin'),
  store: memoryStore('auth:admin', 15 * 60_000) as unknown as Options['store'],
  message: {
    success: false,
    message: 'Terlalu banyak percobaan login. Coba lagi dalam beberapa menit.',
  },
});

/**
 * Client portal login.
 *
 * Much stricter than the admin limiter: the portal password IS the customer's
 * phone number, which is low-entropy and guessable (Indonesian mobile numbers
 * follow the `08xx` pattern). 5 attempts / 15 min per IP.
 */
export const clientLoginLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: keyGen('auth:client'),
  store: memoryStore('auth:client', 15 * 60_000) as unknown as Options['store'],
  message: {
    success: false,
    message: 'Terlalu banyak percobaan login. Coba lagi dalam beberapa menit.',
  },
});

/**
 * Midtrans webhook.
 *
 * Midtrans retries notifications on its own schedule, so the ceiling has to be
 * generous enough not to drop a legitimate retry storm: 120 / min per IP. This
 * is a flood guard, not an auth guard — authenticity is enforced by the SHA-512
 * signature check in the controller.
 */
export const webhookLimiter = rateLimit({
  windowMs: 60_000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: keyGen('webhook:midtrans'),
  store: memoryStore('webhook:midtrans', 60_000) as unknown as Options['store'],
  message: { success: false, message: 'Terlalu banyak notifikasi masuk.' },
});

/**
 * Generic write limiter for authenticated admin mutations.
 * Keeps a runaway script from hammering the DB or the router.
 */
export const adminWriteLimiter = rateLimit({
  windowMs: 60_000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: keyGen('write:admin'),
  store: memoryStore('write:admin', 60_000) as unknown as Options['store'],
  message: { success: false, message: 'Terlalu banyak permintaan. Coba lagi sebentar lagi.' },
});

/** True when the shared Redis client is connected — used by the health check. */
export function isRedisReady(): boolean {
  return redis.status === 'ready';
}
