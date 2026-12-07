import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Tests for the MikroTik BullMQ worker.
 *
 * The worker is the only place where the router actually gets touched in
 * production, so the behaviours under test are the ones that keep a paying
 * customer from being left isolated:
 *   - the audit mirror row is flipped to PROCESSING *before* the router call,
 *     and to DONE only after it succeeded;
 *   - a job with no `jobRecordId` still executes (defensive: older rows);
 *   - a failed attempt releases `bullJobId` only once the retries are
 *     exhausted, so the reconciler does not enqueue a duplicate in parallel.
 */

/** Captures the processor and event handlers so tests can drive them. */
class FakeWorker {
  static last: FakeWorker | undefined;
  static readonly instances: FakeWorker[] = [];

  readonly name: string;
  readonly processor: (job: unknown) => Promise<unknown>;
  readonly handlers = new Map<string, (...args: unknown[]) => unknown>();
  readonly options: unknown;

  constructor(name: string, processor: (job: unknown) => Promise<unknown>, options: unknown) {
    this.name = name;
    this.processor = processor;
    this.options = options;
    FakeWorker.last = this;
    FakeWorker.instances.push(this);
  }

  on(event: string, handler: (...args: unknown[]) => unknown): this {
    this.handlers.set(event, handler);
    return this;
  }

  /** Invoke a registered event handler as BullMQ would. */
  emit(event: string, ...args: unknown[]): unknown {
    return this.handlers.get(event)?.(...args);
  }
}

vi.mock('bullmq', () => ({
  Worker: FakeWorker,
  // `mikrotik.queue.ts` builds a real Queue at import time; a stub keeps that
  // import side-effect free (no Redis connection) while still exporting the
  // module's own MIKROTIK_QUEUE_NAME constant.
  Queue: class {
    add = vi.fn().mockResolvedValue({ id: 'job-1' });
  },
}));
vi.mock('../../config/redis', () => ({ redis: {} }));

/**
 * Local Prisma fake.
 *
 * Deliberately NOT imported from `tests/integration/helpers`: that module calls
 * `vi.mock()` at import time for `mikrotik.queue`, and because those calls are
 * hoisted and registered globally they would replace the queue module in this
 * file too — dropping `MIKROTIK_QUEUE_NAME` and making the worker throw at
 * construction. Defining the fake inline keeps this file's module graph clean.
 */
const prismaMock = {
  mikrotikJob: {
    update: vi.fn(),
  },
};

vi.mock('../../config/prisma', () => ({ prisma: prismaMock }));

vi.mock('../mikrotikJobRunner', () => ({
  executeMikrotikJob: vi.fn(),
  markJobDone: vi.fn(),
}));

const { startMikrotikWorker } = await import('./mikrotik.worker');
const { executeMikrotikJob, markJobDone } = await import('../mikrotikJobRunner');

/** Minimal `Job` stand-in carrying only the fields the worker reads. */
function fakeJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bull-1',
    data: {
      jobRecordId: 'row-1',
      jobType: 'SET_PROFILE_AND_DISCONNECT',
      routerId: 'router-1',
      username: 'budi',
      profile: 'isolir',
    },
    attemptsMade: 0,
    opts: { attempts: 5 },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  FakeWorker.instances.length = 0;
  FakeWorker.last = undefined;
  vi.mocked(executeMikrotikJob).mockResolvedValue(undefined);
  vi.mocked(markJobDone).mockResolvedValue(undefined);
  prismaMock.mikrotikJob.update.mockResolvedValue({});
});

describe('startMikrotikWorker', () => {
  it('creates the worker on the mikrotik queue with the requested concurrency', () => {
    const worker = startMikrotikWorker(4);
    expect(worker).toBeInstanceOf(FakeWorker);
    expect(FakeWorker.last?.name).toBe('mikrotik-queue');
    expect(FakeWorker.last?.options).toMatchObject({ concurrency: 4, connection: {} });
  });

  it('defaults to concurrency 1 so router writes are serialised', () => {
    startMikrotikWorker();
    expect(FakeWorker.last?.options).toMatchObject({ concurrency: 1 });
  });

  it('registers failed, completed and error handlers', () => {
    startMikrotikWorker();
    expect([...FakeWorker.last!.handlers.keys()]).toEqual(['failed', 'completed', 'error']);
  });
});

describe('processJob', () => {
  it('executes the shared runner and reports success', async () => {
    startMikrotikWorker();
    const result = await FakeWorker.last!.processor(fakeJob());
    expect(executeMikrotikJob).toHaveBeenCalledWith(
      expect.objectContaining({ jobType: 'SET_PROFILE_AND_DISCONNECT', username: 'budi' }),
    );
    expect(result).toEqual({ ok: true });
  });

  it('marks the row PROCESSING before the router call and DONE after it', async () => {
    const order: string[] = [];
    vi.mocked(executeMikrotikJob).mockImplementation(async () => {
      order.push('execute');
    });
    vi.mocked(markJobDone).mockImplementation(async () => {
      order.push('done');
    });
    prismaMock.mikrotikJob.update.mockImplementation(async () => {
      order.push('processing');
      return {};
    });

    startMikrotikWorker();
    await FakeWorker.last!.processor(fakeJob());

    expect(order).toEqual(['processing', 'execute', 'done']);
  });

  it('records the attempt number as attemptsMade + 1', async () => {
    startMikrotikWorker();
    await FakeWorker.last!.processor(fakeJob({ attemptsMade: 2 }));
    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: { status: 'PROCESSING', attempts: 3 },
    });
  });

  it('skips the mirror-row writes when the job has no jobRecordId', async () => {
    startMikrotikWorker();
    await FakeWorker.last!.processor(
      fakeJob({ data: { jobType: 'DISCONNECT_SESSION', routerId: 'router-1', username: 'budi' } }),
    );
    expect(prismaMock.mikrotikJob.update).not.toHaveBeenCalled();
    expect(markJobDone).not.toHaveBeenCalled();
    expect(executeMikrotikJob).toHaveBeenCalledTimes(1);
  });

  it('does not mark the row DONE when the router call throws', async () => {
    vi.mocked(executeMikrotikJob).mockRejectedValue(new Error('router offline'));
    startMikrotikWorker();
    await expect(FakeWorker.last!.processor(fakeJob())).rejects.toThrow('router offline');
    expect(markJobDone).not.toHaveBeenCalled();
  });

  it('still runs the router work when the PROCESSING write fails', async () => {
    prismaMock.mikrotikJob.update.mockRejectedValue(new Error('db down'));
    startMikrotikWorker();
    await expect(FakeWorker.last!.processor(fakeJob())).resolves.toEqual({ ok: true });
    expect(executeMikrotikJob).toHaveBeenCalledTimes(1);
  });
});

describe('failed handler', () => {
  /**
   * The `bullJobId` bookkeeping here is what keeps the reconciler from racing
   * this worker. A non-final failure must keep the id (BullMQ still owns the
   * retry); only the final failure releases it for manual/reconciled recovery.
   */
  it('keeps the row QUEUED and retains bullJobId while retries remain', async () => {
    startMikrotikWorker();
    const job = fakeJob({ attemptsMade: 2, opts: { attempts: 5 } });
    await FakeWorker.last!.emit('failed', job, new Error('router offline'));

    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: {
        status: 'QUEUED',
        attempts: 2,
        lastError: 'router offline',
      },
    });
  });

  it('marks the row FAILED and releases bullJobId on the final attempt', async () => {
    startMikrotikWorker();
    const job = fakeJob({ attemptsMade: 5, opts: { attempts: 5 } });
    await FakeWorker.last!.emit('failed', job, new Error('profile tidak ada'));

    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: {
        status: 'FAILED',
        attempts: 5,
        lastError: 'profile tidak ada',
        bullJobId: null,
      },
    });
  });

  it('defaults to 5 attempts when the job carries no opts.attempts', async () => {
    startMikrotikWorker();
    const job = fakeJob({ attemptsMade: 5, opts: {} });
    await FakeWorker.last!.emit('failed', job, new Error('timeout'));
    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }),
    );
  });

  it('treats an attempt beyond the configured limit as final', async () => {
    startMikrotikWorker();
    const job = fakeJob({ attemptsMade: 7, opts: { attempts: 5 } });
    await FakeWorker.last!.emit('failed', job, new Error('boom'));
    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ bullJobId: null }) }),
    );
  });

  it('skips the DB write when the failed job has no jobRecordId', async () => {
    startMikrotikWorker();
    const job = fakeJob({
      attemptsMade: 5,
      opts: { attempts: 5 },
      data: { jobType: 'DISCONNECT_SESSION', routerId: 'router-1', username: 'budi' },
    });
    await FakeWorker.last!.emit('failed', job, new Error('boom'));
    expect(prismaMock.mikrotikJob.update).not.toHaveBeenCalled();
  });

  it('does not throw when the failure write itself fails', async () => {
    prismaMock.mikrotikJob.update.mockRejectedValue(new Error('db down'));
    startMikrotikWorker();
    await expect(
      FakeWorker.last!.emit('failed', fakeJob({ attemptsMade: 5 }), new Error('boom')),
    ).resolves.toBeUndefined();
  });

  it('survives a failed event with no job attached', async () => {
    startMikrotikWorker();
    await expect(FakeWorker.last!.emit('failed', undefined, new Error('boom'))).resolves.toBeUndefined();
    expect(prismaMock.mikrotikJob.update).not.toHaveBeenCalled();
  });
});

describe('completed and error handlers', () => {
  it('logs a completed job without touching the database', () => {
    startMikrotikWorker();
    expect(() => FakeWorker.last!.emit('completed', { id: 'bull-1' })).not.toThrow();
    expect(prismaMock.mikrotikJob.update).not.toHaveBeenCalled();
  });

  it('logs a worker-level error without throwing', () => {
    startMikrotikWorker();
    expect(() => FakeWorker.last!.emit('error', new Error('redis gone'))).not.toThrow();
  });
});
