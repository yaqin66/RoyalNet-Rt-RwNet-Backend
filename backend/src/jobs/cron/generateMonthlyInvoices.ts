import cron, { type ScheduledTask } from 'node-cron';
import { env } from '../../config/env';
import { generateMonthlyInvoices } from '../../utils/billingGenerator';
import { logActivity } from '../../utils/activityLog';
import { withCronLock } from '../../utils/cronLock';
import { createLogger } from '../../utils/logger';

const log = createLogger('billing-cron');

export interface RunBillingResult {
  created: number;
  skipped: number;
  periodMonth: number;
  periodYear: number;
}

/**
 * Automatic monthly billing job.
 *
 * Schedule: 00:05 on the 1st of every month (`5 0 1 * *` by default).
 * Creates a PENDING invoice for every ACTIVE customer for the current period.
 * Idempotent: customers that already have an invoice for the period are skipped.
 *
 * Wrapped in a Redis lock so a second API instance (or a PM2 restart race)
 * cannot generate the same period twice.
 */
export async function runBillingJob(now = new Date()): Promise<RunBillingResult | null> {
  return withCronLock('billing', 60 * 60_000, () => runBillingJobUnlocked(now));
}

/** The actual generation pass, without the distributed lock. */
export async function runBillingJobUnlocked(now = new Date()): Promise<RunBillingResult> {
  const periodMonth = now.getMonth() + 1;
  const periodYear = now.getFullYear();

  const result = await generateMonthlyInvoices({
    periodMonth,
    periodYear,
    onlyActive: true,
  });

  await logActivity({
    actor: 'system:cron',
    action: 'BILLING_RUN',
    entity: 'Transaction',
    detail: {
      created: result.created.length,
      skipped: result.skipped.length,
      periodMonth,
      periodYear,
    },
  });

  log.info('Generasi tagihan selesai', {
    created: result.created.length,
    skipped: result.skipped.length,
    periodMonth,
    periodYear,
  });

  return {
    created: result.created.length,
    skipped: result.skipped.length,
    periodMonth,
    periodYear,
  };
}

let task: ScheduledTask | null = null;

/** Register the monthly automatic billing cron. */
export function startBillingCron(): void {
  if (!env.CRON_BILLING_ENABLED) {
    log.info('Cron dinonaktifkan', { reason: 'CRON_BILLING_ENABLED=false' });
    return;
  }

  if (!cron.validate(env.CRON_BILLING_SCHEDULE)) {
    log.error('Ekspresi cron tidak valid', { schedule: env.CRON_BILLING_SCHEDULE });
    return;
  }

  task = cron.schedule(env.CRON_BILLING_SCHEDULE, () => {
    runBillingJob().catch((err) => {
      log.error('Gagal menjalankan tugas billing', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  });

  log.info('Cron dijadwalkan', { schedule: env.CRON_BILLING_SCHEDULE });
}

export function stopBillingCron(): void {
  task?.stop();
  task = null;
}
