import { Queue, type JobsOptions } from 'bullmq';
import { createHash } from 'node:crypto';
import { redis } from '../../config/redis';
import type { MikrotikJobType } from '@prisma/client';

export const MIKROTIK_QUEUE_NAME = 'mikrotik-queue';

export interface MikrotikJobData {
  /** Mirror row id in `mikrotik_jobs` (used for audit + status tracking). */
  jobRecordId?: string;
  jobType: MikrotikJobType;
  routerId: string;
  customerId?: string;
  username: string;
  password?: string;
  profile?: string;
  /** PPP profile rate-limit for SYNC_PROFILE (e.g. "20M/20M"). */
  rateLimit?: string;
  /** PPP profile local-address (gateway subnet) for SYNC_PROFILE. */
  localAddress?: string | null;
  /** Free-text comment written to the PPP profile (audit hint in Winbox). */
  comment?: string;
}

export const mikrotikQueue = new Queue<MikrotikJobData>(MIKROTIK_QUEUE_NAME, {
  connection: redis,
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      // Exponential backoff: 5m -> 10m -> 20m -> 40m -> 80m
      type: 'exponential',
      delay: 5 * 60 * 1000,
    },
    removeOnComplete: { age: 60 * 60 * 24 * 7, count: 1000 },
    removeOnFail: { age: 60 * 60 * 24 * 30 },
  },
});

/**
 * How long we are willing to block an HTTP request waiting on Redis.
 *
 * ioredis is already retrying in the background; a healthy local Memurai
 * answers in well under 1 ms, so 2 s is generous. Anything beyond that means
 * Redis is down, and the caller is better off taking the fallback path than
 * making the admin stare at a spinner.
 */
const ENQUEUE_TIMEOUT_MS = 2000;

/**
 * Build a deterministic BullMQ job id for a MikroTik operation.
 *
 * Why this matters: BullMQ ignores an `add()` whose job id already exists in the
 * queue *while it is still queued or delayed*. Before this, a double-clicked
 * "isolir" button or a cron sweep overlapping a manual action enqueued two jobs
 * for the same customer and the router received the same write twice. RouterOS
 * itself tolerates that (the functions are idempotent), but each duplicate still
 * costs a TCP connection + login, and the Jobs menu showed the same work twice.
 *
 * The key is derived from the *intent* of the job rather than a timestamp:
 *   type + router + username + target profile
 *
 * Deliberately NOT part of the key:
 *   - `password` — a password change for the same user is a genuinely different
 *     operation only when the profile is unchanged, so callers that re-create a
 *     secret after a password edit pass an explicit `opts.jobId` suffix.
 *   - `jobRecordId` — every enqueue creates a fresh audit row; the row id must
 *     not defeat de-duplication.
 *
 * Callers may still override via `opts.jobId`, and jobs already moved to
 * "completed" are removable, so a *legitimate* repeat (e.g. re-syncing the same
 * profile next month) is not blocked — only the concurrent duplicate is.
 */
export function buildMikrotikJobId(data: MikrotikJobData): string {
  const parts: string[] = [data.jobType, data.routerId, data.username];
  if (data.profile) parts.push(data.profile);
  if (data.jobType === 'CREATE_SECRET' && data.password) {
    // Include a short digest so "fix the password" is not swallowed as a
    // duplicate of "create the secret". A digest keeps the raw password out of
    // Redis keys, where it would otherwise be visible to anyone with redis-cli.
    parts.push(`pw${createHash('sha1').update(data.password).digest('hex').slice(0, 12)}`);
  }
  return parts.map((part) => part.replace(/[^A-Za-z0-9_.-]/g, '_')).join(':');
}

/**
 * Enqueue a MikroTik operation.
 *
 * BullMQ/ioredis is configured with `maxRetriesPerRequest: null`, which means
 * `queue.add()` will keep retrying forever when Redis is unreachable instead of
 * rejecting. That would hang the user-facing request (the DB row is already
 * committed, but the HTTP response never arrives). We race the enqueue against
 * a timeout so a dead Redis can never block the API for more than
 * `ENQUEUE_TIMEOUT_MS`.
 */
export async function enqueueMikrotikJob(
  data: MikrotikJobData,
  opts: JobsOptions = {},
): Promise<string | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const job = await Promise.race([
      mikrotikQueue.add(data.jobType, data, {
        ...opts,
        // Caller-supplied ids win; otherwise de-duplicate by intent.
        //
        // This must come AFTER `...opts`: spreading first and then assigning
        // makes the intent unambiguous and immune to property-order mistakes.
        jobId: opts.jobId ?? buildMikrotikJobId(data),
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Redis tidak merespons (timeout enqueue job)')),
          ENQUEUE_TIMEOUT_MS,
        );
      }),
    ]);
    return job.id;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
