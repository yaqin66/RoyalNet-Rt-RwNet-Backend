import { Worker, type Job } from 'bullmq';
import { redis } from '../../config/redis';
import { prisma } from '../../config/prisma';
import { MIKROTIK_QUEUE_NAME, type MikrotikJobData } from '../queues/mikrotik.queue';
import { executeMikrotikJob, markJobDone } from '../mikrotikJobRunner';

/**
 * Worker that talks to the MikroTik RouterOS API.
 *
 * Resilience: every job inherits the queue's exponential backoff
 * (5 attempts starting at 5 minutes). If the router is offline / rebooting,
 * the job is retried automatically until it eventually succeeds, so a customer
 * that already paid is never left isolated because of a router restart.
 *
 * Concurrency is 1 by default. RouterOS is a single-threaded management API on
 * modest hardware: parallel writers make it drop requests under load and, worse,
 * two jobs for the *same* customer (isolir + reactivate racing) can interleave
 * and leave the secret on the wrong profile. Serialising the queue removes that
 * class of bug; throughput is bounded by router round-trips, which is the real
 * limit anyway. Raise it only after measuring a specific router's behaviour.
 *
 * The actual router work lives in `executeMikrotikJob` so the Redis-less inline
 * fallback (see `queueRouterJob`) behaves identically.
 */
async function processJob(job: Job<MikrotikJobData>): Promise<unknown> {
  const data = job.data;
  // eslint-disable-next-line no-console
  console.log(
    `[mikrotik-worker] job=${job.id} type=${data.jobType} user=${data.username} attempt=${job.attemptsMade + 1}`,
  );

  if (data.jobRecordId) {
    await prisma.mikrotikJob
      .update({
        where: { id: data.jobRecordId },
        data: { status: 'PROCESSING', attempts: job.attemptsMade + 1 },
      })
      .catch(() => undefined);
  }

  await executeMikrotikJob(data);

  if (data.jobRecordId) {
    await markJobDone(data.jobRecordId);
  }

  return { ok: true };
}

export function startMikrotikWorker(concurrency = 1): Worker<MikrotikJobData> {
  const worker = new Worker<MikrotikJobData>(MIKROTIK_QUEUE_NAME, processJob, {
    connection: redis,
    concurrency,
  });

  worker.on('failed', async (job, err) => {
    const attempts = job?.opts?.attempts ?? 5;
    const isFinal = (job?.attemptsMade ?? 0) >= attempts;
    // eslint-disable-next-line no-console
    console.error(
      `[mikrotik-worker] job=${job?.id} gagal (${job?.attemptsMade}/${attempts}): ${err.message}`,
    );

    if (job?.data?.jobRecordId) {
      await prisma.mikrotikJob
        .update({
          where: { id: job.data.jobRecordId },
          data: {
            status: isFinal ? 'FAILED' : 'QUEUED',
            attempts: job.attemptsMade,
            lastError: err.message,
            // A non-final failure is still owned by BullMQ and will be retried
            // by *this* worker on its own schedule. Keep bullJobId so the
            // reconciler (which only picks up bullJobId = NULL) does not
            // enqueue a second copy in parallel. Once the retries are exhausted
            // we release the row: bullJobId = NULL + status FAILED means
            // "final failure, needs a human or a manual re-queue".
            ...(isFinal ? { bullJobId: null } : {}),
          },
        })
        .catch(() => undefined);
    }
  });

  worker.on('completed', (job) => {
    // eslint-disable-next-line no-console
    console.log(`[mikrotik-worker] job=${job.id} selesai`);
  });

  worker.on('error', (err) => {
    // eslint-disable-next-line no-console
    console.error('[mikrotik-worker] error:', err.message);
  });

  return worker;
}
