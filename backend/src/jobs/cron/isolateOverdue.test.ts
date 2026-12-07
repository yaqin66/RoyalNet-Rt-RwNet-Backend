import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockExternalServices } from '../../../tests/integration/helpers';

mockExternalServices();

vi.mock('../../utils/activityLog', () => ({ logActivity: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../utils/cronLock', () => ({
  // Bypass the lock: these tests drive the unlocked sweep directly anyway.
  withCronLock: vi.fn(<T>(_key: string, _ttl: number, fn: () => Promise<T>) => fn()),
}));
vi.mock('node-cron', () => {
  const schedule = vi.fn(() => ({ stop: vi.fn() }));
  return {
    default: { schedule, validate: vi.fn(() => true) },
    validate: vi.fn(() => true),
  };
});

const { runIsolationJobUnlocked } = await import('./isolateOverdue');
const { prismaMock } = await import('../../../tests/integration/helpers');

/**
 * The isolir sweep is the highest-stakes cron in the app: it suspends real
 * customers' internet. These tests pin down the three documented rules and the
 * "router down must not lose the DB state" ordering guarantee.
 */
describe('runIsolationJobUnlocked', () => {
  const NOW = new Date('2026-03-15T00:01:00');

  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.mikrotikRouter.findFirst.mockResolvedValue({ id: 'router-1' });
  });

  const makeCustomer = (overrides: Record<string, unknown> = {}) => ({
    id: 'cust-1',
    pppoeUsername: 'budi',
    routerId: 'router-1',
    status: 'ACTIVE',
    dueDate: 10,
    transactions: [{ id: 'trx-1', paymentStatus: 'PENDING' }],
    ...overrides,
  });

  it('isolates an ACTIVE customer past dueDate with an unpaid invoice', async () => {
    prismaMock.customer.findMany.mockResolvedValue([makeCustomer()]);
    prismaMock.customer.update.mockResolvedValue({});
    prismaMock.mikrotikJob.create.mockResolvedValue({ id: 'job-1' });
    prismaMock.mikrotikJob.update.mockResolvedValue({});

    const result = await runIsolationJobUnlocked(NOW);

    expect(result).toEqual({ processed: 1, isolated: 1, skipped: 0 });
    expect(prismaMock.customer.update).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      data: { status: 'ISOLATED' },
    });
  });

  it('skips a customer with no unpaid transaction for the period', async () => {
    prismaMock.customer.findMany.mockResolvedValue([makeCustomer({ transactions: [] })]);

    const result = await runIsolationJobUnlocked(NOW);

    expect(result).toEqual({ processed: 1, isolated: 0, skipped: 1 });
    expect(prismaMock.customer.update).not.toHaveBeenCalled();
  });

  it('skips (but does not isolate) when no router can be resolved', async () => {
    prismaMock.customer.findMany.mockResolvedValue([makeCustomer({ routerId: null })]);
    prismaMock.mikrotikRouter.findFirst.mockResolvedValue(null);

    const result = await runIsolationJobUnlocked(NOW);

    expect(result).toEqual({ processed: 1, isolated: 0, skipped: 1 });
    expect(prismaMock.customer.update).not.toHaveBeenCalled();
    expect(prismaMock.mikrotikJob.create).not.toHaveBeenCalled();
  });

  it('queries only ACTIVE customers whose dueDate has arrived', async () => {
    prismaMock.customer.findMany.mockResolvedValue([]);

    await runIsolationJobUnlocked(NOW);

    const args = prismaMock.customer.findMany.mock.calls[0][0];
    expect(args.where.status).toBe('ACTIVE');
    expect(args.where.dueDate).toEqual({ lte: 15 });
    // Only unpaid statuses may trigger isolation — a PAID invoice must not.
    const txWhere = args.include.transactions.where;
    expect(txWhere.periodMonth).toBe(3);
    expect(txWhere.periodYear).toBe(2026);
    expect(txWhere.paymentStatus.in).toEqual(['PENDING', 'EXPIRED', 'FAILED']);
    expect(txWhere.paymentStatus.in).not.toContain('PAID');
  });

  it('marks the DB before enqueueing so a dead router cannot leave the customer online', async () => {
    const order: string[] = [];
    prismaMock.customer.findMany.mockResolvedValue([makeCustomer()]);
    prismaMock.customer.update.mockImplementation(async () => {
      order.push('db-update');
      return {};
    });
    prismaMock.mikrotikJob.create.mockImplementation(async () => {
      order.push('job-create');
      return { id: 'job-1' };
    });
    prismaMock.mikrotikJob.update.mockResolvedValue({});

    await runIsolationJobUnlocked(NOW);

    expect(order).toEqual(['db-update', 'job-create']);
  });

  it('enqueues SET_PROFILE_AND_DISCONNECT against the isolation profile', async () => {
    const { enqueueMikrotikJob } = await import('../queues/mikrotik.queue');
    prismaMock.customer.findMany.mockResolvedValue([makeCustomer()]);
    prismaMock.customer.update.mockResolvedValue({});
    prismaMock.mikrotikJob.create.mockResolvedValue({ id: 'job-1' });
    prismaMock.mikrotikJob.update.mockResolvedValue({});

    await runIsolationJobUnlocked(NOW);

    expect(enqueueMikrotikJob).toHaveBeenCalledWith(
      expect.objectContaining({
        jobType: 'SET_PROFILE_AND_DISCONNECT',
        username: 'budi',
        routerId: 'router-1',
        customerId: 'cust-1',
      }),
    );
  });

  it('handles a mixed batch and reports accurate counts', async () => {
    prismaMock.customer.findMany.mockResolvedValue([
      makeCustomer({ id: 'c1', pppoeUsername: 'u1' }),
      makeCustomer({ id: 'c2', pppoeUsername: 'u2', transactions: [] }),
      makeCustomer({ id: 'c3', pppoeUsername: 'u3' }),
    ]);
    prismaMock.customer.update.mockResolvedValue({});
    prismaMock.mikrotikJob.create.mockResolvedValue({ id: 'job-x' });
    prismaMock.mikrotikJob.update.mockResolvedValue({});

    const result = await runIsolationJobUnlocked(NOW);

    expect(result).toEqual({ processed: 3, isolated: 2, skipped: 1 });
  });
});
