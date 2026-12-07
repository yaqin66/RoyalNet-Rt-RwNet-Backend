import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(5000),
  CORS_ORIGIN: z.string().default('http://localhost:5173,http://localhost:5174'),

  DATABASE_URL: z.string(),
  REDIS_HOST: z.string().default('127.0.0.1'),
  REDIS_PORT: z.coerce.number().default(6379),
  REDIS_PASSWORD: z.string().optional().default(''),
  REDIS_DB: z.coerce.number().default(0),

  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  JWT_EXPIRES_IN: z.string().default('12h'),
  CLIENT_JWT_EXPIRES_IN: z.string().default('7d'),

  MIKROTIK_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'MIKROTIK_ENCRYPTION_KEY must be 64 hex characters (32 bytes)'),
  MIKROTIK_FALLBACK_ROUTER_ID: z.string().optional().default(''),

  MIDTRANS_SERVER_KEY: z.string(),
  MIDTRANS_CLIENT_KEY: z.string(),
  MIDTRANS_IS_PRODUCTION: z
    .string()
    .default('false')
    .transform((v) => v.toLowerCase() === 'true'),

  ISOLATION_PROFILE_NAME: z.string().default('Profile_Isolir'),

  /**
   * What to do when Redis (BullMQ) is unreachable.
   *
   * - `sync` (default): execute the job inline, in the HTTP request, using the
   *   MikroTik service directly. The DB row is updated to DONE/FAILED
   *   immediately, so the Pelanggan menu and the router never drift apart even
   *   on a laptop with no Redis installed.
   * - `queue`: leave the job QUEUED. The worker's recovery sweep
   *   (`src/jobs/queues/mikrotikReconciler.ts`) re-enqueues it within
   *   RECONCILE_INTERVAL_MS of Redis becoming reachable again, so the router
   *   operation is delayed - never silently dropped.
   */
  MIKROTIK_QUEUE_FALLBACK: z.enum(['sync', 'queue']).default('sync'),
  CRON_ISOLIR_ENABLED: z
    .string()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false'),
  CRON_ISOLIR_SCHEDULE: z.string().default('1 0 * * *'),

  CRON_BILLING_ENABLED: z
    .string()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false'),
  CRON_BILLING_SCHEDULE: z.string().default('5 0 1 * *'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('âŒ Invalid environment variables:');
  // eslint-disable-next-line no-console
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;

export const corsOrigins = env.CORS_ORIGIN.split(',')
  .map((o) => o.trim())
  .filter(Boolean);

export const redisConnection = {
  host: env.REDIS_HOST,
  port: env.REDIS_PORT,
  password: env.REDIS_PASSWORD || undefined,
  db: env.REDIS_DB,
  maxRetriesPerRequest: null as null,
};

/**
 * Whether error responses may include `err.stack`.
 *
 * Stack traces are only a development aid, but they leak absolute file paths,
 * directory structure and dependency versions. They are therefore limited to
 * `development`, and can be switched off entirely with `EXPOSE_ERROR_STACK=false`
 * when demoing the API to someone else.
 */
export const exposeErrorStack =
  env.NODE_ENV === 'development' && process.env.EXPOSE_ERROR_STACK !== 'false';
