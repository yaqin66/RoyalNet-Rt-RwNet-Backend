import { prisma } from '../config/prisma';
import { env } from '../config/env';
import { enqueueMikrotikJob } from '../jobs/queues/mikrotik.queue';
import {
  executeMikrotikJob,
  markJobDone,
  markJobFailed,
  markJobProcessing,
} from '../jobs/mikrotikJobRunner';
import { toRateLimit } from './mikrotik.service';
import { createLogger } from '../utils/logger';
import type { Package } from '@prisma/client';
import type { MikrotikJobType } from '@prisma/client';

const log = createLogger('package-profile');

/**
 * Bridge between the `Package` table and RouterOS `/ppp/profile`.
 *
 * The router is the source of truth for what actually shapes a customer's
 * speed; the database is the source of truth for what the package *should* be.
 * Every mutation therefore ends in a `SYNC_PROFILE` (or `DELETE_PROFILE`) job
 * that reconciles the two, using the exact same queue + audit-mirror path as
 * customer provisioning (`queueRouterJob` in `customer.controller.ts`).
 */

/** Marker written to `pppProfileOwner` when this app created the profile. */
export const PPP_OWNER_BILLING = 'billing';

/**
 * Which router owns the PPP profiles of a package.
 *
 * Packages are global, while PPP profiles live on a specific router, so the
 * package menu uses the same precedence the customer menu uses: an explicit
 * override, then `MIKROTIK_FALLBACK_ROUTER_ID`, then the oldest active router.
 */
export async function resolvePackageRouterId(explicit?: string | null): Promise<string | null> {
  if (explicit) return explicit;
  if (env.MIKROTIK_FALLBACK_ROUTER_ID) return env.MIKROTIK_FALLBACK_ROUTER_ID;
  const first = await prisma.mikrotikRouter.findFirst({
    where: { isActive: true },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  return first?.id ?? null;
}

export interface PackageProfileJobInput {
  jobType: Extract<MikrotikJobType, 'SYNC_PROFILE' | 'DELETE_PROFILE'>;
  /** Stored in `MikrotikJob.customerId`, which is a free-form String column. */
  packageId?: string;
  profile: string;
  rateLimit?: string;
  localAddress?: string | null;
  comment?: string;
  routerId?: string | null;
}

/**
 * Queue one PPP-profile job and keep the audit mirror row in sync.
 *
 * Never throws: the package mutation has already been committed, so a dead
 * router or a dead Redis must not turn a successful save into a 500. The reason
 * is recorded in `mikrotik_jobs.lastError` and shown in the Antrean Router menu.
 */
export async function queuePackageProfileJob(input: PackageProfileJobInput): Promise<void> {
  const routerId = await resolvePackageRouterId(input.routerId);

  const jobRecord = await prisma.mikrotikJob.create({
    data: {
      jobType: input.jobType,
      customerId: input.packageId,
      routerId,
      payload: {
        profile: input.profile,
        rateLimit: input.rateLimit ?? null,
        localAddress: input.localAddress ?? null,
        packageId: input.packageId ?? null,
      },
    },
  });

  if (!routerId) {
    // Nothing to sync against yet. Keeping the row FAILED (rather than QUEUED)
    // means it is visible in the Jobs menu instead of retrying forever.
    await markJobFailed(
      jobRecord.id,
      'Belum ada router aktif. Tambahkan di menu Router MikroTik, lalu tekan "Sinkronkan ke router" pada paket ini.',
    );
    return;
  }

  const jobData = {
    jobRecordId: jobRecord.id,
    jobType: input.jobType,
    routerId,
    customerId: input.packageId,
    // `username` is unused by these job types but is part of the payload shape.
    username: input.profile,
    profile: input.profile,
    rateLimit: input.rateLimit,
    localAddress: input.localAddress ?? null,
    comment: input.comment,
  };

  try {
    const bullJobId = await enqueueMikrotikJob(jobData);
    await prisma.mikrotikJob.update({
      where: { id: jobRecord.id },
      data: { bullJobId: bullJobId ?? null },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);

    // Redis down — same fallback contract as the customer menu.
    if (env.MIKROTIK_QUEUE_FALLBACK === 'sync') {
      log.warn('Redis tidak tersedia; menjalankan job langsung ke router', {
        jobType: input.jobType,
        profile: input.profile,
        error: message,
      });
      await markJobProcessing(jobRecord.id);
      try {
        await executeMikrotikJob(jobData);
        await markJobDone(jobRecord.id);
        return;
      } catch (syncErr) {
        const syncMessage = syncErr instanceof Error ? syncErr.message : String(syncErr);
        await markJobFailed(jobRecord.id, syncMessage);
        log.error('Job gagal di router (mode sinkron)', {
          jobType: input.jobType,
          profile: input.profile,
          error: syncMessage,
        });
        return;
      }
    }

    log.error('Gagal enqueue job ke BullMQ', {
      jobType: input.jobType,
      profile: input.profile,
      error: message,
    });
    await prisma.mikrotikJob
      .update({ where: { id: jobRecord.id }, data: { lastError: message } })
      .catch(() => undefined);
  }
}

/**
 * Convert a package into the `SYNC_PROFILE` payload.
 * Returns an error message (Indonesian) when `speedLimit` is not a valid
 * RouterOS rate-limit, so the controller can reject *before* saving.
 */
export function buildSyncPayload(
  pkg: Pick<Package, 'id' | 'mikrotikProfileName' | 'speedLimit' | 'pppLocalAddress'>,
): { ok: true; rateLimit: string } | { ok: false; message: string } {
  const rateLimit = toRateLimit(pkg.speedLimit);
  if (!rateLimit) {
    return {
      ok: false,
      message:
        `Limit kecepatan "${pkg.speedLimit}" tidak dikenali RouterOS. ` +
        'Gunakan format seperti 20M/20M, 10M/2M, atau 20M.',
    };
  }
  return { ok: true, rateLimit };
}

/** Parse the optional `?routerId=` query shared by the sync endpoints. */
export function syncComment(name: string): string {
  return `Paket "${name}" — dikelola ISP Billing`;
}
