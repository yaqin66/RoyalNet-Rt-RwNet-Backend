import { prisma } from '../../config/prisma';
import { enqueueMikrotikJob, type MikrotikJobData } from './mikrotik.queue';
import { executeMikrotikJob, markJobDone, markJobFailed, markJobProcessing } from '../mikrotikJobRunner';
import { env } from '../../config/env';

/**
 * Re-enqueue MikroTik jobs that never made it into BullMQ.
 *
 * Background: `mikrotik_jobs` is the audit mirror. A row is written *before* the
 * job is enqueued, so when Redis is down (or the enqueue race times out) the row
 * exists with `bullJobId = NULL` while BullMQ knows nothing about it. Nothing
 * would ever process it — the web UI would show the customer as ACTIVE while the
 * router still has the old/isolated profile.
 *
 * This sweep closes that gap. It runs inside the worker process, so it only
 * fires when Redis is actually reachable (the worker could not start otherwise).
 * A job that is already in BullMQ has `bullJobId` set and is skipped.
 */
export async function reconcilePendingMikrotikJobs(): Promise<number> {
  const pending = await prisma.mikrotikJob.findMany({
    where: {
      status: 'QUEUED',
      // Only rows BullMQ has never accepted.
      bullJobId: null,
      // A job without a router has nothing to talk to.
      routerId: { not: null },
      // Never resurrect a job older than this — a month-old create would collide
      // with whatever was configured manually on the router since.
      createdAt: { gte: new Date(Date.now() - RECONCILE_MAX_AGE_MS) },
    },
    orderBy: { createdAt: 'asc' },
    take: RECONCILE_BATCH_SIZE,
  });

  let recovered = 0;

  for (const record of pending) {
    const payload = (record.payload ?? {}) as {
      username?: string;
      profile?: string;
      reason?: string;
    };

    if (!payload.username || !record.routerId) {
      await markJobFailed(record.id, 'Payload tidak lengkap: username/router kosong, job tidak dapat diulang');
      continue;
    }

    const routerId = record.routerId;

    try {
      // Keep the same fallback contract as the HTTP path: when inline execution
      // is configured, run it right here instead of queueing.
      if (env.MIKROTIK_QUEUE_FALLBACK === 'sync') {
        await markJobProcessing(record.id);
        const inlineData: MikrotikJobData = {
          jobRecordId: record.id,
          jobType: record.jobType,
          routerId,
          customerId: record.customerId ?? undefined,
          username: payload.username,
          // The DB row never stores the PPPoE password (it is encrypted on the
          // customer), so a CREATE_SECRET cannot be replayed inline.
          profile: payload.profile,
        };
        if (record.jobType === 'CREATE_SECRET') {
          await markJobFailed(
            record.id,
            'Job CREATE_SECRET tidak dapat diulang otomatis (password tidak disimpan di payload). ' +
              'Simpan ulang pelanggan atau jalankan ulang dari menu Pelanggan.',
          );
          continue;
        }
        await executeMikrotikJob(inlineData);
        await markJobDone(record.id);
        recovered += 1;
        continue;
      }

      const bullJobId = await enqueueMikrotikJob({
        jobRecordId: record.id,
        jobType: record.jobType,
        routerId,
        customerId: record.customerId ?? undefined,
        username: payload.username,
        profile: payload.profile,
      });

      if (!bullJobId) {
        // BullMQ accepted the job but handed back no id. Persist null so a
        // later sweep can retry instead of silently marking it recovered.
        // eslint-disable-next-line no-console
        console.warn(
          `[mikrotik-reconciler] BullMQ tidak mengembalikan id untuk ${record.jobType} ${payload.username}; akan dicoba lagi`,
        );
        continue;
      }

      await prisma.mikrotikJob.update({
        where: { id: record.id },
        data: { bullJobId, lastError: null },
      });
      recovered += 1;
    } catch (err) {
      // Redis flickered again; leave the row QUEUED and try next sweep.
      const message = err instanceof Error ? err.message : String(err);
      await prisma.mikrotikJob
        .update({ where: { id: record.id }, data: { lastError: message } })
        .catch(() => undefined);
      break;
    }
  }

  if (recovered > 0) {
    // eslint-disable-next-line no-console
    console.log(`[mikrotik-reconciler] ${recovered} job tertunda dipulihkan`);
  }

  return recovered;
}

/** How often the worker sweeps for stranded jobs. */
const RECONCILE_INTERVAL_MS = Number(process.env.RECONCILE_INTERVAL_MS ?? 60_000);
const RECONCILE_BATCH_SIZE = 50;
const RECONCILE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Start the periodic sweep. Returns a stop function for graceful shutdown.
 *
 * `setInterval` is `unref`ed so it never keeps the process alive on its own.
 */
export function startMikrotikReconciler(): () => void {
  const tick = () => {
    void reconcilePendingMikrotikJobs().catch((err: unknown) => {
      // eslint-disable-next-line no-console
      console.error('[mikrotik-reconciler] gagal:', err instanceof Error ? err.message : err);
    });
  };

  // First sweep shortly after boot so pending work drains as soon as the worker
  // comes up, instead of waiting a full interval.
  const initial = setTimeout(tick, 5_000);
  const interval = setInterval(tick, RECONCILE_INTERVAL_MS);
  initial.unref();
  interval.unref();

  return () => {
    clearTimeout(initial);
    clearInterval(interval);
  };
}
