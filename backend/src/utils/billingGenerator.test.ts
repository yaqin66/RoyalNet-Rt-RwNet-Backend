import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `generateMonthlyInvoices` decides who gets billed. It is money-critical and is
 * invoked from two places (the cron and the admin UI), so the two properties
 * that matter most are:
 *
 *   1. Idempotency — running it twice for the same period must not create a
 *      second invoice for anyone.
 *   2. Selection — only the intended customers are billed (`ACTIVE` unless the
 *      caller explicitly asks otherwise).
 *
 * Prisma is mocked so the tests describe the decisions, not the database.
 */
const prismaMock = {
  customer: { findMany: vi.fn() },
  transaction: { findMany: vi.fn(), create: vi.fn(), findFirst: vi.fn() },
};
vi.mock('../config/prisma', () => ({ prisma: prismaMock }));

const { generateMonthlyInvoices } = await import('./billingGenerator');

const customer = (id: string, username: string, price = 250000) => ({
  id,
  pppoeUsername: username,
  status: 'ACTIVE',
  package: { price },
});

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.transaction.findMany.mockResolvedValue([]);
  prismaMock.transaction.findFirst.mockResolvedValue(null);
  prismaMock.transaction.create.mockImplementation(
    async ({ data }: { data: { invoiceNumber: string } }) => ({
      id: `tx-${data.invoiceNumber}`,
      ...data,
    }),
  );
});

describe('generateMonthlyInvoices — invoice numbering', () => {
  it('creates one invoice per customer with sequential numbers', async () => {
    prismaMock.customer.findMany.mockResolvedValue([
      customer('c1', 'user-1'),
      customer('c2', 'user-2'),
    ]);
    // First call finds nothing, second finds the first invoice.
    prismaMock.transaction.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ invoiceNumber: 'INV/202601/0001' });

    const result = await generateMonthlyInvoices({ periodMonth: 1, periodYear: 2026 });

    expect(result.created).toEqual(['INV/202601/0001', 'INV/202601/0002']);
    expect(result.total).toBe(2);
    expect(result.skipped).toEqual([]);
  });

  it('bills the package price and starts each invoice UNPAID/PENDING', async () => {
    prismaMock.customer.findMany.mockResolvedValue([customer('c1', 'user-1', 375000)]);

    await generateMonthlyInvoices({ periodMonth: 3, periodYear: 2026 });

    const { data } = prismaMock.transaction.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(data).toMatchObject({
      customerId: 'c1',
      amount: 375000,
      periodMonth: 3,
      periodYear: 2026,
      paymentStatus: 'PENDING',
      invoiceStatus: 'UNPAID',
    });
  });
});

describe('generateMonthlyInvoices — idempotency', () => {
  it('skips customers that already have an invoice for the period', async () => {
    prismaMock.customer.findMany.mockResolvedValue([
      customer('c1', 'user-1'),
      customer('c2', 'user-2'),
    ]);
    prismaMock.transaction.findMany.mockResolvedValue([{ customerId: 'c1' }]);

    const result = await generateMonthlyInvoices({ periodMonth: 1, periodYear: 2026 });

    expect(result.skipped).toEqual(['user-1']);
    expect(result.created).toHaveLength(1);
    // Only the un-invoiced customer was written.
    expect(prismaMock.transaction.create).toHaveBeenCalledTimes(1);
    const { data } = prismaMock.transaction.create.mock.calls[0][0] as {
      data: { customerId: string };
    };
    expect(data.customerId).toBe('c2');
  });

  it('does nothing at all when every customer is already invoiced', async () => {
    prismaMock.customer.findMany.mockResolvedValue([customer('c1', 'user-1')]);
    prismaMock.transaction.findMany.mockResolvedValue([{ customerId: 'c1' }]);

    const result = await generateMonthlyInvoices({ periodMonth: 1, periodYear: 2026 });

    expect(prismaMock.transaction.create).not.toHaveBeenCalled();
    expect(result).toMatchObject({ created: [], skipped: ['user-1'], total: 1 });
  });

  it('queries existing invoices for the requested period only', async () => {
    prismaMock.customer.findMany.mockResolvedValue([customer('c1', 'user-1')]);

    await generateMonthlyInvoices({ periodMonth: 7, periodYear: 2026 });

    const args = prismaMock.transaction.findMany.mock.calls[0][0] as {
      where: { periodMonth: number; periodYear: number };
    };
    expect(args.where.periodMonth).toBe(7);
    expect(args.where.periodYear).toBe(2026);
  });

  it('retries on a unique-constraint race instead of failing the whole run', async () => {
    prismaMock.customer.findMany.mockResolvedValue([customer('c1', 'user-1')]);
    // Another process grabbed the number first (P2002), then the retry succeeds.
    prismaMock.transaction.create
      .mockRejectedValueOnce(Object.assign(new Error('Unique constraint'), { code: 'P2002' }))
      .mockResolvedValueOnce({ id: 'tx-2' });
    prismaMock.transaction.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ invoiceNumber: 'INV/202601/0001' });

    const result = await generateMonthlyInvoices({ periodMonth: 1, periodYear: 2026 });

    expect(prismaMock.transaction.create).toHaveBeenCalledTimes(2);
    expect(result.created).toEqual(['INV/202601/0002']);
  });

  it('rethrows a non-unique database error', async () => {
    prismaMock.customer.findMany.mockResolvedValue([customer('c1', 'user-1')]);
    prismaMock.transaction.create.mockRejectedValue(
      Object.assign(new Error('connection lost'), { code: 'P1001' }),
    );

    await expect(generateMonthlyInvoices({ periodMonth: 1, periodYear: 2026 })).rejects.toThrow(
      'connection lost',
    );
  });
});

describe('generateMonthlyInvoices — customer selection', () => {
  it('bills only ACTIVE customers by default', async () => {
    prismaMock.customer.findMany.mockResolvedValue([]);

    await generateMonthlyInvoices({ periodMonth: 1, periodYear: 2026 });

    const args = prismaMock.customer.findMany.mock.calls[0][0] as { where: { status: string } };
    expect(args.where.status).toBe('ACTIVE');
  });

  it('includes ISOLATED customers when onlyActive is false, but never INACTIVE', async () => {
    prismaMock.customer.findMany.mockResolvedValue([]);

    await generateMonthlyInvoices({ periodMonth: 1, periodYear: 2026, onlyActive: false });

    const args = prismaMock.customer.findMany.mock.calls[0][0] as {
      where: { status: { not: string } };
    };
    expect(args.where.status).toEqual({ not: 'INACTIVE' });
  });

  it('restricts the run to explicit customer ids when provided', async () => {
    prismaMock.customer.findMany.mockResolvedValue([]);

    await generateMonthlyInvoices({
      periodMonth: 1,
      periodYear: 2026,
      customerIds: ['c1', 'c2'],
    });

    const args = prismaMock.customer.findMany.mock.calls[0][0] as {
      where: { id: { in: string[] } };
    };
    expect(args.where.id).toEqual({ in: ['c1', 'c2'] });
  });

  it('ignores an empty customerIds array rather than billing nobody', async () => {
    prismaMock.customer.findMany.mockResolvedValue([]);

    await generateMonthlyInvoices({ periodMonth: 1, periodYear: 2026, customerIds: [] });

    const args = prismaMock.customer.findMany.mock.calls[0][0] as { where: { id?: unknown } };
    expect(args.where.id).toBeUndefined();
  });
});
