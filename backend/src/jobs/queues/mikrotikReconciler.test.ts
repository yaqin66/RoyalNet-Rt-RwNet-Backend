import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Tests for the stranded-job reconciler.
 *
 * The invariant under test: a `mikrotik_jobs` row written *before* its BullMQ
 * enqueue (so Redis can die in between) must eventually be executed, either by
 * re-enqueueing or by running inline when `MIKROTIK_QUEUE_FALLBACK=sync`.
 * Without this sweep such a row would sit at `QUEUED / bullJobId = NULL`
 * forever while the UI claimed the customer was already ACTIVE.
 */

vi.mock('../../config/prisma', async () => {
  const { prismaMock } = await import('../../../tests/integration/helpers');
  return { prisma: prismaMock };
});

vi.mock('./mikrotik.queue', () => ({
  enqueueMikrotikJob: vi.fn(),
  MIKROTIK_QUEUE_NAME: 'mikrotik',
}));

vi.mock('../mikrotikJobRunner', () => ({
  executeMikrotikJob: vi.fn(),
  markJobDone: vi.fn(),
  markJobFailed: vi.fn(),
  markJobProcessing: vi.fn(),
}));

const { reconcilePendingMikrotikJobs } = await import('./mikrotikReconciler');
const { enqueueMikrotikJob } = await import('./mikrotik.queue');
const { executeMikrotikJob, markJobDone, markJobFailed, markJobProcessing } = await import(
  '../mikrotikJobRunner'
);
const { prismaMock } = await import('../../../tests/integration/helpers');
const { env } = await import('../../config/env');

/** A row exactly as the HTTP path leaves it when the enqueue never happened. */
function strandedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-row-1',
    jobType: 'SET_PROFILE_AND_DISCONNECT',
    routerId: 'router-1',
    customerId: 'cust-1',
    bullJobId: null,
    payload: { username: 'budi', profile: 'isolir' },
    createdAt: new Date(),
    ...overrides,
  };
}

const originalFallback = env.MIKROTIK_QUEUE_FALLBACK;

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.mikrotikJob.findMany.mockResolvedValue([]);
  prismaMock.mikrotikJob.update.mockResolvedValue({});
  vi.mocked(enqueueMikrotikJob).mockResolvedValue('bull-job-1');
  vi.mocked(executeMikrotikJob).mockResolvedValue(undefined);
  vi.mocked(markJobDone).mockResolvedValue(undefined);
  vi.mocked(markJobFailed).mockResolvedValue(undefined);
  vi.mocked(markJobProcessing).mockResolvedValue(undefined);
  env.MIKROTIK_QUEUE_FALLBACK = 'queue';
});

describe('reconcilePendingMikrotikJobs - selection', () => {
  it('returns 0 when nothing is stranded', async () => {
    expect(await reconcilePendingMikrotikJobs()).toBe(0);
    expect(enqueueMikrotikJob).not.toHaveBeenCalled();
  });

  it('only selects rows BullMQ has never accepted', async () => {
    await reconcilePendingMikrotikJobs();

    expect(prismaMock.mikrotikJob.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'QUEUED',
          bullJobId: null,
          routerId: { not: null },
        }),
        orderBy: { createdAt: 'asc' },
        take: 50,
      }),
    );
  });

  it('ignores rows older than the max age so it never resurrects stale work', async () => {
    await reconcilePendingMikrotikJobs();

    const where = prismaMock.mikrotikJob.findMany.mock.calls[0][0].where as {
      createdAt: { gte: Date };
    };
    const ageMs = Date.now() - where.createdAt.gte.getTime();
    // 30 days, within a second of slack for the test's own runtime.
    expect(ageMs).toBeGreaterThanOrEqual(30 * 24 * 60 * 60 * 1000 - 1000);
    expect(ageMs).toBeLessThanOrEqual(30 * 24 * 60 * 60 * 1000 + 5000);
  });
});

describe('reconcilePendingMikrotikJobs - queue mode', () => {
  it('re-enqueues a stranded row and records the new BullMQ id', async () => {
    prismaMock.mikrotikJob.findMany.mockResolvedValue([strandedRow()]);

    const recovered = await reconcilePendingMikrotikJobs();

    expect(recovered).toBe(1);
    expect(enqueueMikrotikJob).toHaveBeenCalledWith({
      jobRecordId: 'job-row-1',
      jobType: 'SET_PROFILE_AND_DISCONNECT',
      routerId: 'router-1',
      customerId: 'cust-1',
      username: 'budi',
      profile: 'isolir',
    });
    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'job-row-1' },
      data: { bullJobId: 'bull-job-1', lastError: null },
    });
  });

  it('does not execute the job inline in queue mode', async () => {
    prismaMock.mikrotikJob.findMany.mockResolvedValue([strandedRow()]);

    await reconcilePendingMikrotikJobs();

    expect(executeMikrotikJob).not.toHaveBeenCalled();
  });

  /**
   * If BullMQ accepts the job but returns no id, the row must stay recoverable.
   * Writing `bullJobId: undefined` or marking it recovered would lose the job.
   */
  it('leaves the row QUEUED when BullMQ returns no id', async () => {
    vi.mocked(enqueueMikrotikJob).mockResolvedValue(undefined);
    prismaMock.mikrotikJob.findMany.mockResolvedValue([strandedRow()]);

    const recovered = await reconcilePendingMikrotikJobs();

    expect(recovered).toBe(0);
    expect(prismaMock.mikrotikJob.update).not.toHaveBeenCalled();
  });

  it('recovers multiple rows and returns the count', async () => {
    prismaMock.mikrotikJob.findMany.mockResolvedValue([
      strandedRow({ id: 'job-row-1' }),
      strandedRow({ id: 'job-row-2', payload: { username: 'siti', profile: 'isolir' } }),
    ]);

    expect(await reconcilePendingMikrotikJobs()).toBe(2);
  });
});

describe('reconcilePendingMikrotikJobs - sync fallback mode', () => {
  beforeEach(() => {
    env.MIKROTIK_QUEUE_FALLBACK = 'sync';
  });

  it('runs the job inline instead of enqueueing', async () => {
    prismaMock.mikrotikJob.findMany.mockResolvedValue([strandedRow()]);

    const recovered = await reconcilePendingMikrotikJobs();

    expect(executeMikrotikJob).toHaveBeenCalledWith({
      jobRecordId: 'job-row-1',
      jobType: 'SET_PROFILE_AND_DISCONNECT',
      routerId: 'router-1',
      customerId: 'cust-1',
      username: 'budi',
      profile: 'isolir',
    });
    expect(markJobDone).toHaveBeenCalledWith('job-row-1');
    expect(enqueueMikrotikJob).not.toHaveBeenCalled();
    expect(recovered).toBe(1);
  });

  it('marks the row PROCESSING before running it', async () => {
    const order: string[] = [];
    vi.mocked(markJobProcessing).mockImplementation(async () => {
      order.push('processing');
    });
    vi.mocked(executeMikrotikJob).mockImplementation(async () => {
      order.push('execute');
    });
    vi.mocked(markJobDone).mockImplementation(async () => {
      order.push('done');
    });
    prismaMock.mikrotikJob.findMany.mockResolvedValue([strandedRow()]);

    await reconcilePendingMikrotikJobs();

    expect(order).toEqual(['processing', 'execute', 'done']);
  });

  /**
   * The PPPoE password is encrypted on the customer row and deliberately never
   * stored in the job payload, so a CREATE_SECRET cannot be replayed inline.
   * Re-running it would create a secret with an empty password.
   */
  it('refuses to replay CREATE_SECRET inline and fails the row with guidance', async () => {
    prismaMock.mikrotikJob.findMany.mockResolvedValue([
      strandedRow({
        jobType: 'CREATE_SECRET',
        payload: { username: 'budi', profile: 'paket-10mbps' },
      }),
    ]);

    const recovered = await reconcilePendingMikrotikJobs();

    expect(executeMikrotikJob).not.toHaveBeenCalled();
    expect(markJobFailed).toHaveBeenCalledWith(
      'job-row-1',
      expect.stringContaining('CREATE_SECRET'),
    );
    expect(recovered).toBe(0);
  });

  it('does not mark a refused CREATE_SECRET as done', async () => {
    prismaMock.mikrotikJob.findMany.mockResolvedValue([strandedRow({ jobType: 'CREATE_SECRET' })]);

    await reconcilePendingMikrotikJobs();

    expect(markJobDone).not.toHaveBeenCalled();
  });
});

describe('reconcilePendingMikrotikJobs - incomplete payloads', () => {
  it('fails a row whose payload has no username', async () => {
    prismaMock.mikrotikJob.findMany.mockResolvedValue([
      strandedRow({ payload: { profile: 'isolir' } }),
    ]);

    const recovered = await reconcilePendingMikrotikJobs();

    expect(markJobFailed).toHaveBeenCalledWith(
      'job-row-1',
      expect.stringContaining('Payload tidak lengkap'),
    );
    expect(enqueueMikrotikJob).not.toHaveBeenCalled();
    expect(recovered).toBe(0);
  });

  it('fails a row whose payload is null', async () => {
    prismaMock.mikrotikJob.findMany.mockResolvedValue([strandedRow({ payload: null })]);

    expect(await reconcilePendingMikrotikJobs()).toBe(0);
    expect(markJobFailed).toHaveBeenCalledWith(
      'job-row-1',
      expect.stringContaining('Payload tidak lengkap'),
    );
  });

  it('continues to the next row after failing one', async () => {
    prismaMock.mikrotikJob.findMany.mockResolvedValue([
      strandedRow({ id: 'job-row-bad', payload: { profile: 'isolir' } }),
      strandedRow({ id: 'job-row-good' }),
    ]);

    const recovered = await reconcilePendingMikrotikJobs();

    expect(markJobFailed).toHaveBeenCalledWith('job-row-bad', expect.any(String));
    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'job-row-good' } }),
    );
    expect(recovered).toBe(1);
  });
});

describe('reconcilePendingMikrotikJobs - redis failure', () => {
  /**
   * A Redis blip mid-sweep must not lose the remaining rows. The loop breaks so
   * the next tick retries them, and the current row keeps its error for triage.
   */
  it('stops the sweep and records the error when the enqueue throws', async () => {
    vi.mocked(enqueueMikrotikJob).mockRejectedValue(new Error('redis down'));
    prismaMock.mikrotikJob.findMany.mockResolvedValue([
      strandedRow({ id: 'job-row-1' }),
      strandedRow({ id: 'job-row-2' }),
    ]);

    const recovered = await reconcilePendingMikrotikJobs();

    expect(recovered).toBe(0);
    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'job-row-1' },
      data: { lastError: 'redis down' },
    });
    // Row 2 was never attempted: the loop breaks so the next sweep retries.
    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledTimes(1);
  });

  it('never throws even when the error-recording write also fails', async () => {
    vi.mocked(enqueueMikrotikJob).mockRejectedValue(new Error('redis down'));
    prismaMock.mikrotikJob.findMany.mockResolvedValue([strandedRow()]);
    prismaMock.mikrotikJob.update.mockRejectedValue(new Error('db down'));

    await expect(reconcilePendingMikrotikJobs()).resolves.toBe(0);
  });

  it('handles a non-Error rejection without crashing', async () => {
    vi.mocked(enqueueMikrotikJob).mockRejectedValue('just a string');
    prismaMock.mikrotikJob.findMany.mockResolvedValue([strandedRow()]);

    await expect(reconcilePendingMikrotikJobs()).resolves.toBe(0);
    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'job-row-1' },
      data: { lastError: 'just a string' },
    });
  });
});

afterEach(() => {
  env.MIKROTIK_QUEUE_FALLBACK = originalFallback;
});
