import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Tests for the Package <-> RouterOS profile bridge.
 *
 * Contract under test: a package mutation is already committed when these
 * helpers run, so *nothing* here may throw — a dead Redis or a dead router must
 * degrade into a recorded `lastError`, never into a 500 for the admin.
 *
 * Like the worker test, this file defines its own fakes instead of importing
 * `tests/integration/helpers`, because that module registers global `vi.mock`
 * calls for `mikrotik.queue` which would hide the real module here.
 */

const prismaMock = {
  mikrotikRouter: { findFirst: vi.fn() },
  mikrotikJob: { create: vi.fn(), update: vi.fn() },
};

vi.mock('../config/prisma', () => ({ prisma: prismaMock }));
vi.mock('../jobs/queues/mikrotik.queue', () => ({ enqueueMikrotikJob: vi.fn() }));
vi.mock('../jobs/mikrotikJobRunner', () => ({
  executeMikrotikJob: vi.fn(),
  markJobDone: vi.fn(),
  markJobFailed: vi.fn(),
  markJobProcessing: vi.fn(),
}));

const {
  resolvePackageRouterId,
  queuePackageProfileJob,
  buildSyncPayload,
  syncComment,
  PPP_OWNER_BILLING,
} = await import('./packageProfile.service');
const { enqueueMikrotikJob } = await import('../jobs/queues/mikrotik.queue');
const { executeMikrotikJob, markJobDone, markJobFailed, markJobProcessing } = await import(
  '../jobs/mikrotikJobRunner'
);
const { env } = await import('../config/env');

const originalFallbackRouter = env.MIKROTIK_FALLBACK_ROUTER_ID;
const originalQueueFallback = env.MIKROTIK_QUEUE_FALLBACK;

beforeEach(() => {
  vi.clearAllMocks();
  // Default: an active router exists, so the job actually reaches the queue.
  // Tests that need the "no router configured" branch override this to null.
  prismaMock.mikrotikRouter.findFirst.mockResolvedValue({ id: 'router-oldest' });
  prismaMock.mikrotikJob.create.mockResolvedValue({ id: 'row-1' });
  prismaMock.mikrotikJob.update.mockResolvedValue({});
  vi.mocked(enqueueMikrotikJob).mockResolvedValue('bull-1');
  vi.mocked(executeMikrotikJob).mockResolvedValue(undefined);
  vi.mocked(markJobDone).mockResolvedValue(undefined);
  vi.mocked(markJobFailed).mockResolvedValue(undefined);
  vi.mocked(markJobProcessing).mockResolvedValue(undefined);
});

describe('resolvePackageRouterId', () => {
  it('prefers an explicit router id over everything else', async () => {
    expect(await resolvePackageRouterId('router-explicit')).toBe('router-explicit');
    expect(prismaMock.mikrotikRouter.findFirst).not.toHaveBeenCalled();
  });

  it('falls back to the configured fallback router', async () => {
    env.MIKROTIK_FALLBACK_ROUTER_ID = 'router-fallback';
    try {
      expect(await resolvePackageRouterId()).toBe('router-fallback');
      expect(prismaMock.mikrotikRouter.findFirst).not.toHaveBeenCalled();
    } finally {
      env.MIKROTIK_FALLBACK_ROUTER_ID = originalFallbackRouter;
    }
  });

  it('ignores the fallback when an explicit id is given', async () => {
    env.MIKROTIK_FALLBACK_ROUTER_ID = 'router-fallback';
    try {
      expect(await resolvePackageRouterId('router-explicit')).toBe('router-explicit');
    } finally {
      env.MIKROTIK_FALLBACK_ROUTER_ID = originalFallbackRouter;
    }
  });

  it('uses the oldest active router as the last resort', async () => {
    prismaMock.mikrotikRouter.findFirst.mockResolvedValue({ id: 'router-oldest' });
    expect(await resolvePackageRouterId()).toBe('router-oldest');
    expect(prismaMock.mikrotikRouter.findFirst).toHaveBeenCalledWith({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
  });

  it('returns null when no router exists at all', async () => {
    prismaMock.mikrotikRouter.findFirst.mockResolvedValue(null);
    expect(await resolvePackageRouterId()).toBeNull();
  });

  it('treats an empty explicit id as absent and keeps searching', async () => {
    prismaMock.mikrotikRouter.findFirst.mockResolvedValue({ id: 'router-oldest' });
    expect(await resolvePackageRouterId('')).toBe('router-oldest');
  });
});

describe('buildSyncPayload', () => {
  const base = {
    id: 'pkg-1',
    mikrotikProfileName: 'Paket_20M',
    pppLocalAddress: '10.10.10.1',
  };

  it('returns the RouterOS rate-limit for a valid speed', () => {
    expect(buildSyncPayload({ ...base, speedLimit: '20M/20M' })).toEqual({
      ok: true,
      rateLimit: '20M/20M',
    });
  });

  it('rejects an unparseable speed with an actionable Indonesian message', () => {
    const result = buildSyncPayload({ ...base, speedLimit: 'unlimited' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain('unlimited');
      expect(result.message).toContain('20M/20M');
    }
  });

  it('rejects an empty speed', () => {
    expect(buildSyncPayload({ ...base, speedLimit: '' }).ok).toBe(false);
  });
});

describe('syncComment', () => {
  it('quotes the package name and attributes the change', () => {
    expect(syncComment('Paket_20M')).toBe('Paket "Paket_20M" \u2014 dikelola ISP Billing');
  });
});

describe('PPP_OWNER_BILLING', () => {
  it('is the marker value stored in pppProfileOwner', () => {
    expect(PPP_OWNER_BILLING).toBe('billing');
  });
});

describe('queuePackageProfileJob', () => {
  const input = {
    jobType: 'SYNC_PROFILE' as const,
    packageId: 'pkg-1',
    profile: 'Paket_20M',
    rateLimit: '20M/20M',
    localAddress: '10.10.10.1',
    comment: syncComment('Paket_20M'),
  };

  it('creates the audit row then enqueues and stores the BullMQ id', async () => {
    const order: string[] = [];
    prismaMock.mikrotikJob.create.mockImplementation(async () => {
      order.push('create');
      return { id: 'row-1' };
    });
    vi.mocked(enqueueMikrotikJob).mockImplementation(async () => {
      order.push('enqueue');
      return 'bull-1';
    });
    prismaMock.mikrotikJob.update.mockImplementation(async () => {
      order.push('update');
      return {};
    });

    await queuePackageProfileJob(input);

    expect(order).toEqual(['create', 'enqueue', 'update']);
    expect(prismaMock.mikrotikJob.create).toHaveBeenCalledWith({
      data: {
        jobType: 'SYNC_PROFILE',
        customerId: 'pkg-1',
        routerId: 'router-oldest',
        payload: {
          profile: 'Paket_20M',
          rateLimit: '20M/20M',
          localAddress: '10.10.10.1',
          packageId: 'pkg-1',
        },
      },
    });
    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: { bullJobId: 'bull-1' },
    });
    expect(executeMikrotikJob).not.toHaveBeenCalled();
  });

  it('builds the queue payload from the input, using the profile as username', async () => {
    prismaMock.mikrotikRouter.findFirst.mockResolvedValue({ id: 'router-oldest' });
    await queuePackageProfileJob(input);
    expect(enqueueMikrotikJob).toHaveBeenCalledWith({
      jobRecordId: 'row-1',
      jobType: 'SYNC_PROFILE',
      routerId: 'router-oldest',
      customerId: 'pkg-1',
      username: 'Paket_20M',
      profile: 'Paket_20M',
      rateLimit: '20M/20M',
      localAddress: '10.10.10.1',
      comment: 'Paket "Paket_20M" \u2014 dikelola ISP Billing',
    });
  });

  it('stores null when the queue returns no id', async () => {
    vi.mocked(enqueueMikrotikJob).mockResolvedValue(undefined);
    await queuePackageProfileJob(input);
    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: { bullJobId: null },
    });
  });

  it('marks the row FAILED and skips enqueueing when no router is configured', async () => {
    prismaMock.mikrotikRouter.findFirst.mockResolvedValue(null);
    await queuePackageProfileJob({ ...input, routerId: null });

    expect(prismaMock.mikrotikJob.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ routerId: null }) }),
    );
    expect(markJobFailed).toHaveBeenCalledWith(
      'row-1',
      expect.stringContaining('Belum ada router aktif'),
    );
    expect(enqueueMikrotikJob).not.toHaveBeenCalled();
  });

  it('runs inline when Redis fails and fallback is sync', async () => {
    vi.mocked(enqueueMikrotikJob).mockRejectedValue(new Error('Redis down'));
    env.MIKROTIK_QUEUE_FALLBACK = 'sync';
    try {
      await queuePackageProfileJob(input);
    } finally {
      env.MIKROTIK_QUEUE_FALLBACK = originalQueueFallback;
    }

    expect(markJobProcessing).toHaveBeenCalledWith('row-1');
    expect(executeMikrotikJob).toHaveBeenCalledWith(
      expect.objectContaining({ jobType: 'SYNC_PROFILE', profile: 'Paket_20M' }),
    );
    expect(markJobDone).toHaveBeenCalledWith('row-1');
    expect(markJobFailed).not.toHaveBeenCalled();
  });

  it('records the router error when the inline fallback run fails', async () => {
    vi.mocked(enqueueMikrotikJob).mockRejectedValue(new Error('Redis down'));
    vi.mocked(executeMikrotikJob).mockRejectedValue(new Error('profile tidak ada di router'));
    env.MIKROTIK_QUEUE_FALLBACK = 'sync';
    try {
      await expect(queuePackageProfileJob(input)).resolves.toBeUndefined();
    } finally {
      env.MIKROTIK_QUEUE_FALLBACK = originalQueueFallback;
    }

    expect(markJobDone).not.toHaveBeenCalled();
    expect(markJobFailed).toHaveBeenCalledWith('row-1', 'profile tidak ada di router');
  });

  it('never throws when Redis is down and fallback is not sync', async () => {
    vi.mocked(enqueueMikrotikJob).mockRejectedValue(new Error('Redis tidak merespons'));
    env.MIKROTIK_QUEUE_FALLBACK = 'queue';
    try {
      await expect(queuePackageProfileJob(input)).resolves.toBeUndefined();
    } finally {
      env.MIKROTIK_QUEUE_FALLBACK = originalQueueFallback;
    }

    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: { lastError: 'Redis tidak merespons' },
    });
    expect(executeMikrotikJob).not.toHaveBeenCalled();
  });

  it('never throws even when recording the failure also fails', async () => {
    vi.mocked(enqueueMikrotikJob).mockRejectedValue(new Error('Redis down'));
    prismaMock.mikrotikJob.update.mockRejectedValue(new Error('db down'));
    env.MIKROTIK_QUEUE_FALLBACK = 'queue';
    try {
      await expect(queuePackageProfileJob(input)).resolves.toBeUndefined();
    } finally {
      env.MIKROTIK_QUEUE_FALLBACK = originalQueueFallback;
    }
  });

  it('handles a non-Error rejection from the queue', async () => {
    vi.mocked(enqueueMikrotikJob).mockRejectedValue('boom');
    env.MIKROTIK_QUEUE_FALLBACK = 'queue';
    try {
      await queuePackageProfileJob(input);
    } finally {
      env.MIKROTIK_QUEUE_FALLBACK = originalQueueFallback;
    }
    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: { lastError: 'boom' },
    });
  });

  it('supports DELETE_PROFILE jobs end to end', async () => {
    prismaMock.mikrotikRouter.findFirst.mockResolvedValue({ id: 'router-oldest' });
    await queuePackageProfileJob({
      jobType: 'DELETE_PROFILE',
      profile: 'Paket_Lama',
      routerId: 'router-1',
    });
    expect(enqueueMikrotikJob).toHaveBeenCalledWith(
      expect.objectContaining({
        jobType: 'DELETE_PROFILE',
        profile: 'Paket_Lama',
        routerId: 'router-1',
      }),
    );
  });
});
