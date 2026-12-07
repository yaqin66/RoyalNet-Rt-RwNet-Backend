import cron, { type ScheduledTask } from 'node-cron';
import { prisma } from '../../config/prisma';
import { env } from '../../config/env';
import { enqueueMikrotikJob } from '../queues/mikrotik.queue';
import { logActivity } from '../../utils/activityLog';
import { withCronLock } from '../../utils/cronLock';
import { createLogger } from '../../utils/logger';

const log = createLogger('isolir-cron');

/**
 * Resolve the router a customer belongs to.
 * Falls back to MIKROTIK_FALLBACK_ROUTER_ID when the customer has no router.
 */
async function resolveRouterId(explicit: string | null): Promise<string | null> {
  if (explicit) return explicit;
  if (env.MIKROTIK_FALLBACK_ROUTER_ID) return env.MIKROTIK_FALLBACK_ROUTER_ID;

  const firstActive = await prisma.mikrotikRouter.findFirst({
    where: { isActive: true },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  return firstActive?.id ?? null;
}

/**
 * Automatic isolation job.
 *
 * Schedule: 00:01 every day (`1 0 * * *` by default).
 * Rules:
 *   1. Customer status === ACTIVE
 *   2. today >= customer.dueDate (day of month)
 *   3. customer has a PENDING transaction for the current period (unpaid)
 *   -> set status = ISOLATED in DB
 *   -> enqueue a BullMQ job to move the PPP secret to the isolation profile
 *      and disconnect the active session.
 */
export async function runIsolationJob(now = new Date()): Promise<{
  processed: number;
  isolated: number;
  skipped: number;
} | null> {
  // A full isolir sweep can touch hundreds of customers and open one router
  // connection per customer, so give the lock a generous TTL. If the run
  // overruns it, the token check on release prevents deleting a newer lock.
  return withCronLock('isolir', 60 * 60_000, () => runIsolationJobUnlocked(now));
}

/**
 * The actual sweep, without the distributed lock.
 * Exported so `scripts/` and tests can drive it directly.
 */
export async function runIsolationJobUnlocked(now = new Date()): Promise<{
  processed: number;
  isolated: number;
  skipped: number;
}> {
  const periodMonth = now.getMonth() + 1;
  const periodYear = now.getFullYear();
  const today = now.getDate();

  const candidates = await prisma.customer.findMany({
    where: {
      status: 'ACTIVE',
      dueDate: { lte: today },
    },
    include: {
      package: true,
      transactions: {
        where: {
          periodMonth,
          periodYear,
          paymentStatus: { in: ['PENDING', 'EXPIRED', 'FAILED'] },
        },
        select: { id: true, paymentStatus: true },
      },
    },
  });

  let isolated = 0;
  let skipped = 0;

  for (const customer of candidates) {
    // Rule 3: must have an unpaid transaction in the current period.
    if (customer.transactions.length === 0) {
      skipped += 1;
      continue;
    }

    const routerId = await resolveRouterId(customer.routerId);
    if (!routerId) {
      log.warn('Pelanggan tidak punya router, dilewati', {
        username: customer.pppoeUsername,
      });
      skipped += 1;
      continue;
    }

    // 1. Update DB first so the customer is marked immediately, even if the router is down.
    await prisma.customer.update({
      where: { id: customer.id },
      data: { status: 'ISOLATED' },
    });

    // 2. Persist an audit row and enqueue the router operation.
    const jobRecord = await prisma.mikrotikJob.create({
      data: {
        jobType: 'SET_PROFILE_AND_DISCONNECT',
        customerId: customer.id,
        routerId,
        payload: {
          username: customer.pppoeUsername,
          profile: env.ISOLATION_PROFILE_NAME,
          reason: 'OVERDUE',
        },
      },
    });

    const bullJobId = await enqueueMikrotikJob({
      jobRecordId: jobRecord.id,
      jobType: 'SET_PROFILE_AND_DISCONNECT',
      routerId,
      customerId: customer.id,
      username: customer.pppoeUsername,
      profile: env.ISOLATION_PROFILE_NAME,
    });

    await prisma.mikrotikJob.update({
      where: { id: jobRecord.id },
      data: { bullJobId: bullJobId ?? null },
    });

    isolated += 1;
  }

  await logActivity({
    actor: 'system:cron',
    action: 'ISOLIR_RUN',
    entity: 'Customer',
    detail: { isolated, skipped, periodMonth, periodYear, today },
  });

  log.info('Sweep isolir selesai', {
    isolated,
    skipped,
    processed: candidates.length,
    periodMonth,
    periodYear,
  });

  return { processed: candidates.length, isolated, skipped };
}

let task: ScheduledTask | null = null;

/** Register the daily isolir cron. */
export function startIsolationCron(): void {
  if (!env.CRON_ISOLIR_ENABLED) {
    log.info('Cron dinonaktifkan', { reason: 'CRON_ISOLIR_ENABLED=false' });
    return;
  }

  if (!cron.validate(env.CRON_ISOLIR_SCHEDULE)) {
    log.error('Ekspresi cron tidak valid', { schedule: env.CRON_ISOLIR_SCHEDULE });
    return;
  }

  task = cron.schedule(env.CRON_ISOLIR_SCHEDULE, () => {
    runIsolationJob().catch((err) => {
      log.error('Gagal menjalankan tugas isolir', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  });

  log.info('Cron dijadwalkan', { schedule: env.CRON_ISOLIR_SCHEDULE });
}

export function stopIsolationCron(): void {
  task?.stop();
  task = null;
}
