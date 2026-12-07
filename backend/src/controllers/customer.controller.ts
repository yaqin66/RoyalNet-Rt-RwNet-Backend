import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import { prisma } from '../config/prisma';
import { encryptSecret } from '../utils/crypto';
import { BadRequest, Conflict, NotFound } from '../utils/errors';
import { logActivity } from '../utils/activityLog';
import { enqueueMikrotikJob } from '../jobs/queues/mikrotik.queue';
import {
  executeMikrotikJob,
  markJobDone,
  markJobFailed,
  markJobProcessing,
} from '../jobs/mikrotikJobRunner';
import { env } from '../config/env';
import { createLogger } from '../utils/logger';
import type { CustomerInput } from '../validators';
import type { CustomerStatus } from '@prisma/client';

const log = createLogger('customer');

/** Never expose the encrypted PPPoE password to the browser. */
const safeCustomer = <T extends { pppoePassword: string }>(customer: T) => {
  const { pppoePassword, ...rest } = customer;
  void pppoePassword;
  return rest;
};

async function resolveRouterId(explicit?: string | null): Promise<string | null> {
  if (explicit) return explicit;
  if (env.MIKROTIK_FALLBACK_ROUTER_ID) return env.MIKROTIK_FALLBACK_ROUTER_ID;
  const first = await prisma.mikrotikRouter.findFirst({
    where: { isActive: true },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  return first?.id ?? null;
}

/** Enqueue a router job and keep the audit mirror row in sync. */
async function queueRouterJob(input: {
  jobType: 'CREATE_SECRET' | 'UPDATE_PROFILE' | 'DISCONNECT_SESSION' | 'SET_PROFILE_AND_DISCONNECT';
  routerId: string;
  customerId?: string;
  username: string;
  password?: string;
  profile?: string;
  reason?: string;
}): Promise<void> {
  const jobRecord = await prisma.mikrotikJob.create({
    data: {
      jobType: input.jobType,
      customerId: input.customerId,
      routerId: input.routerId,
      payload: {
        username: input.username,
        profile: input.profile,
        reason: input.reason,
      },
    },
  });

  const jobData = {
    jobRecordId: jobRecord.id,
    jobType: input.jobType,
    routerId: input.routerId,
    customerId: input.customerId,
    username: input.username,
    password: input.password,
    profile: input.profile,
  };

  // The mirror row is already persisted, so a failure to reach Redis/BullMQ
  // must NOT hang or fail the caller.
  try {
    const bullJobId = await enqueueMikrotikJob(jobData);

    await prisma.mikrotikJob.update({
      where: { id: jobRecord.id },
      data: { bullJobId: bullJobId ?? null },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);

    // Redis is down. Instead of leaving the job QUEUED forever (which silently
    // desynchronises the web UI from the router), run it right here — the same
    // code the worker would have run.
    //
    // In `queue` mode the row is left QUEUED with `bullJobId = NULL`, and the
    // worker's reconciler (`src/jobs/queues/mikrotikReconciler.ts`) re-enqueues
    // it as soon as Redis is reachable again.
    if (env.MIKROTIK_QUEUE_FALLBACK === 'sync') {
      log.warn('Redis tidak tersedia; menjalankan job langsung ke router', {
        jobType: input.jobType,
        username: input.username,
        error: message,
      });
      await markJobProcessing(jobRecord.id);
      try {
        await executeMikrotikJob(jobData);
        await markJobDone(jobRecord.id);
        log.info('Job selesai di router (mode sinkron)', {
          jobType: input.jobType,
          username: input.username,
        });
        return;
      } catch (syncErr) {
        const syncMessage = syncErr instanceof Error ? syncErr.message : String(syncErr);
        await markJobFailed(jobRecord.id, syncMessage);
        log.error('Job gagal di router (mode sinkron)', {
          jobType: input.jobType,
          username: input.username,
          error: syncMessage,
        });
        return;
      }
    }

    log.error('Gagal enqueue job ke BullMQ', {
      jobType: input.jobType,
      username: input.username,
      error: message,
    });
    await prisma.mikrotikJob
      .update({ where: { id: jobRecord.id }, data: { lastError: message } })
      .catch(() => undefined);
  }
}

const CUSTOMER_INCLUDE = {
  package: { select: { id: true, name: true, price: true, mikrotikProfileName: true } },
  router: { select: { id: true, name: true } },
} as const;

/** GET /api/customers */
export const listCustomers = asyncHandler(async (req: Request, res: Response) => {
  const { status, packageId, search } = req.query as {
    status?: CustomerStatus;
    packageId?: string;
    search?: string;
  };

  const customers = await prisma.customer.findMany({
    where: {
      ...(status ? { status } : {}),
      ...(packageId ? { packageId } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { pppoeUsername: { contains: search, mode: 'insensitive' } },
              { phoneNumber: { contains: search } },
              { odpName: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    include: CUSTOMER_INCLUDE,
    orderBy: { createdAt: 'desc' },
  });

  res.json({ success: true, data: customers.map(safeCustomer) });
});

/** GET /api/customers/:id */
export const getCustomer = asyncHandler(async (req: Request, res: Response) => {
  const customer = await prisma.customer.findUnique({
    where: { id: req.params.id },
    include: {
      ...CUSTOMER_INCLUDE,
      transactions: { orderBy: [{ periodYear: 'desc' }, { periodMonth: 'desc' }], take: 12 },
    },
  });
  if (!customer) throw NotFound('Pelanggan tidak ditemukan');
  res.json({ success: true, data: safeCustomer(customer) });
});

/** POST /api/customers */
export const createCustomer = asyncHandler(async (req: Request, res: Response) => {
  const body = req.body as CustomerInput;
  // ?syncRouter=false keeps this DB-only (no MikroTik job) for isolated testing.
  const { syncRouter } = req.query as unknown as { syncRouter?: boolean };

  const pkg = await prisma.package.findUnique({ where: { id: body.packageId } });
  if (!pkg) throw BadRequest('Paket tidak ditemukan');

  const routerId = await resolveRouterId(body.routerId);

  const customer = await prisma.customer.create({
    data: {
      packageId: body.packageId,
      routerId: routerId ?? undefined,
      name: body.name,
      phoneNumber: body.phoneNumber,
      address: body.address,
      odpName: body.odpName,
      odpPort: body.odpPort,
      odpId: body.odpId ?? null,
      opticalPower: body.opticalPower,
      latitude: body.latitude ?? null,
      longitude: body.longitude ?? null,
      pppoeUsername: body.pppoeUsername,
      pppoePassword: encryptSecret(body.pppoePassword),
      status: body.status,
      dueDate: body.dueDate,
    },
    include: CUSTOMER_INCLUDE,
  });

  if (routerId && syncRouter !== false) {
    await queueRouterJob({
      jobType: 'CREATE_SECRET',
      routerId,
      customerId: customer.id,
      username: body.pppoeUsername,
      password: body.pppoePassword,
      profile: pkg.mikrotikProfileName,
      reason: 'NEW_CUSTOMER',
    });
  }

  await logActivity({
    actor: req.admin!.email,
    action: 'CREATE_CUSTOMER',
    entity: 'Customer',
    entityId: customer.id,
    detail: { pppoeUsername: customer.pppoeUsername },
  });

  res.status(201).json({ success: true, data: safeCustomer(customer) });
});

/** PUT /api/customers/:id */
export const updateCustomer = asyncHandler(async (req: Request, res: Response) => {
  const existing = await prisma.customer.findUnique({ where: { id: req.params.id } });
  if (!existing) throw NotFound('Pelanggan tidak ditemukan');

  const body = req.body as Partial<CustomerInput>;

  let newProfileName: string | null = null;
  if (body.packageId && body.packageId !== existing.packageId) {
    const pkg = await prisma.package.findUnique({ where: { id: body.packageId } });
    if (!pkg) throw BadRequest('Paket tidak ditemukan');
    newProfileName = pkg.mikrotikProfileName;
  }

  const customer = await prisma.customer.update({
    where: { id: req.params.id },
    data: {
      packageId: body.packageId,
      routerId: body.routerId === undefined ? undefined : body.routerId,
      name: body.name,
      phoneNumber: body.phoneNumber,
      address: body.address,
      odpName: body.odpName,
      odpPort: body.odpPort,
      odpId: body.odpId === undefined ? undefined : body.odpId,
      opticalPower: body.opticalPower,
      latitude: body.latitude === undefined ? undefined : body.latitude,
      longitude: body.longitude === undefined ? undefined : body.longitude,
      pppoeUsername: body.pppoeUsername,
      status: body.status,
      dueDate: body.dueDate,
      ...(body.pppoePassword ? { pppoePassword: encryptSecret(body.pppoePassword) } : {}),
    },
    include: CUSTOMER_INCLUDE,
  });

  const routerId = customer.routerId ?? (await resolveRouterId(null));
  if (routerId && newProfileName) {
    await queueRouterJob({
      jobType: 'SET_PROFILE_AND_DISCONNECT',
      routerId,
      customerId: customer.id,
      username: customer.pppoeUsername,
      profile: newProfileName,
      reason: 'PACKAGE_CHANGE',
    });
  }

  await logActivity({
    actor: req.admin!.email,
    action: 'UPDATE_CUSTOMER',
    entity: 'Customer',
    entityId: customer.id,
  });

  res.json({ success: true, data: safeCustomer(customer) });
});

/** DELETE /api/customers/:id */
/**
 * DELETE /api/customers/:id?mode=soft|hard
 *
 * `soft` (default, unchanged behaviour): deactivate instead of deleting when the
 * customer still has transaction history.
 * `hard`: remove the row permanently; rejects with 409 when transactions exist
 * so financial history can never be silently orphaned.
 */
export const deleteCustomer = asyncHandler(async (req: Request, res: Response) => {
  const { mode } = req.query as unknown as { mode?: 'soft' | 'hard' };
  const deleteMode = mode ?? 'soft';

  const existing = await prisma.customer.findUnique({
    where: { id: req.params.id },
    include: { _count: { select: { transactions: true } } },
  });
  if (!existing) throw NotFound('Pelanggan tidak ditemukan');

  if (existing._count.transactions > 0) {
    if (deleteMode === 'hard') {
      throw Conflict(
        `Pelanggan tidak dapat dihapus permanen karena memiliki ${existing._count.transactions} riwayat transaksi. ` +
          'Gunakan mode=soft untuk menonaktifkannya.',
      );
    }

    const customer = await prisma.customer.update({
      where: { id: req.params.id },
      data: { status: 'INACTIVE' },
      include: CUSTOMER_INCLUDE,
    });
    await logActivity({
      actor: req.admin!.email,
      action: 'DEACTIVATE_CUSTOMER',
      entity: 'Customer',
      entityId: customer.id,
    });
    res.json({
      success: true,
      data: safeCustomer(customer),
      message: 'Pelanggan dinonaktifkan karena masih memiliki riwayat transaksi',
    });
    return;
  }

  await prisma.customer.delete({ where: { id: req.params.id } });
  await logActivity({
    actor: req.admin!.email,
    action: 'DELETE_CUSTOMER',
    entity: 'Customer',
    entityId: req.params.id,
  });
  res.json({ success: true, message: 'Pelanggan dihapus' });
});

/** POST /api/customers/:id/isolate — manual isolation by admin. */
export const isolateCustomer = asyncHandler(async (req: Request, res: Response) => {
  const { syncRouter } = req.query as unknown as { syncRouter?: boolean };
  const customer = await prisma.customer.findUnique({ where: { id: req.params.id } });
  if (!customer) throw NotFound('Pelanggan tidak ditemukan');

  const routerId = await resolveRouterId(customer.routerId);
  // A real isolation must reach the router; DB-only mode is for testing.
  if (!routerId && syncRouter !== false) {
    throw BadRequest('Tidak ada router aktif untuk pelanggan ini');
  }

  await prisma.customer.update({ where: { id: customer.id }, data: { status: 'ISOLATED' } });

  if (routerId && syncRouter !== false) {
    await queueRouterJob({
      jobType: 'SET_PROFILE_AND_DISCONNECT',
      routerId,
      customerId: customer.id,
      username: customer.pppoeUsername,
      profile: env.ISOLATION_PROFILE_NAME,
      reason: 'MANUAL',
    });
  }

  await logActivity({
    actor: req.admin!.email,
    action: 'ISOLATE_CUSTOMER',
    entity: 'Customer',
    entityId: customer.id,
  });

  res.json({ success: true, message: `Pelanggan ${customer.pppoeUsername} diisolir` });
});

/** POST /api/customers/:id/activate — manual reactivation by admin. */
export const activateCustomer = asyncHandler(async (req: Request, res: Response) => {
  const { syncRouter } = req.query as unknown as { syncRouter?: boolean };
  const customer = await prisma.customer.findUnique({
    where: { id: req.params.id },
    include: { package: true },
  });
  if (!customer) throw NotFound('Pelanggan tidak ditemukan');

  const routerId = await resolveRouterId(customer.routerId);
  if (!routerId && syncRouter !== false) {
    throw BadRequest('Tidak ada router aktif untuk pelanggan ini');
  }

  await prisma.customer.update({ where: { id: customer.id }, data: { status: 'ACTIVE' } });

  if (routerId && syncRouter !== false) {
    await queueRouterJob({
      jobType: 'SET_PROFILE_AND_DISCONNECT',
      routerId,
      customerId: customer.id,
      username: customer.pppoeUsername,
      profile: customer.package.mikrotikProfileName,
      reason: 'MANUAL_ACTIVATE',
    });
  }

  await logActivity({
    actor: req.admin!.email,
    action: 'ACTIVATE_CUSTOMER',
    entity: 'Customer',
    entityId: customer.id,
  });

  res.json({ success: true, message: `Pelanggan ${customer.pppoeUsername} diaktifkan kembali` });
});
