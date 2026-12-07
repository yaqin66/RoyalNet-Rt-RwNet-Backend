/**
 * Test environment bootstrap — loaded by `vitest.setupFiles` BEFORE any module
 * is imported.
 *
 * `src/config/env.ts` validates `process.env` at import time and calls
 * `process.exit(1)` when a required variable is missing. In a test run that
 * would abort the entire worker instead of failing one file with a readable
 * message, so we install deterministic dummy values here.
 *
 * These values are intentionally NOT secrets: they only need to satisfy the
 * shape checks (`JWT_SECRET` >= 16 chars, `MIKROTIK_ENCRYPTION_KEY` = 64 hex).
 * `DATABASE_URL` points at a database that is never reached — unit tests mock
 * `src/config/prisma`, and integration tests skip themselves when the real
 * database is unavailable (see `tests/integration/helpers.ts`).
 */
process.env.NODE_ENV = 'test';

process.env.DATABASE_URL ??=
  'postgresql://postgres:postgres@localhost:5432/isp_billing_test?schema=public';

process.env.REDIS_HOST ??= '127.0.0.1';
process.env.REDIS_PORT ??= '6379';
process.env.REDIS_DB ??= '15';

// 16+ characters, and stable across runs so JWT assertions are reproducible.
process.env.JWT_SECRET = 'test-jwt-secret-value-not-for-production-use';

// 32 bytes of hex — must match the regex in `config/env.ts`.
process.env.MIKROTIK_ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

process.env.MIDTRANS_SERVER_KEY ??= 'test-midtrans-server-key';
process.env.MIDTRANS_CLIENT_KEY ??= 'test-midtrans-client-key';
process.env.MIDTRANS_IS_PRODUCTION = 'false';

// The cron scheduler must never start during tests.
process.env.CRON_ISOLIR_ENABLED = 'false';
process.env.CRON_BILLING_ENABLED = 'false';

// Keep log noise down: the cron lock / rate limiter warn on Redis failures.
process.env.LOG_LEVEL ??= 'silent';
