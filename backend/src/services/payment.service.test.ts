import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Tests for the Midtrans Snap integration.
 *
 * `createSnapToken` is the "Bayar" button. The costly failure modes are:
 *   - charging a customer who already paid (double payment, refund support
 *     ticket) — guarded by the SUCCESS check;
 *   - issuing a *second* Snap token while the first is still valid, leaving two
 *     payable order ids for one invoice — guarded by the token-reuse branch;
 *   - passing a fractional rupiah amount to Midtrans, which rejects it.
 *
 * A local Prisma fake is used instead of `tests/integration/helpers` because
 * that helper registers global `vi.mock` calls for the BullMQ queue.
 */

const prismaMock = {
  transaction: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  customer: { findUnique: vi.fn() },
};

vi.mock('../config/prisma', () => ({ prisma: prismaMock }));
vi.mock('../config/midtrans', () => ({
  snap: { createTransaction: vi.fn() },
  coreApi: { capture: vi.fn() },
}));

const { createSnapToken, createOrGetPortalSnapToken } = await import('./payment.service');
const { snap } = await import('../config/midtrans');

/** A transaction row as returned by Prisma with the customer relation. */
function txRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tx-1',
    invoiceNumber: 'INV-2026-07-0001',
    amount: 150000,
    paymentStatus: 'UNPENDING' as const,
    midtransSnapToken: null as string | null,
    periodMonth: 7,
    periodYear: 2026,
    customer: { name: 'Budi', phoneNumber: '08123456789', pppoeUsername: 'budi01' },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.transaction.findUnique.mockResolvedValue(txRow());
  prismaMock.transaction.findFirst.mockResolvedValue(null);
  prismaMock.transaction.create.mockResolvedValue(txRow());
  prismaMock.transaction.update.mockResolvedValue({});
  prismaMock.customer.findUnique.mockResolvedValue({
    id: 'cust-1',
    package: { price: 150000 },
  });
  vi.mocked(snap.createTransaction).mockResolvedValue({
    token: 'snap-token-abc',
    redirect_url: 'https://app.sandbox.midtrans.com/snap/v2/vtweb/snap-token-abc',
  });
});

describe('createSnapToken', () => {
  it('creates a Snap transaction and persists the token', async () => {
    const result = await createSnapToken('tx-1');

    expect(snap.createTransaction).toHaveBeenCalledWith({
      transaction_details: {
        order_id: 'INV-2026-07-0001',
        gross_amount: 150000,
      },
      customer_details: {
        first_name: 'Budi',
        phone: '08123456789',
      },
      item_details: [
        {
          id: 'INV-2026-07-0001',
          price: 150000,
          quantity: 1,
          name: 'Internet Juli 2026',
        },
      ],
    });

    expect(prismaMock.transaction.update).toHaveBeenCalledWith({
      where: { id: 'tx-1' },
      data: {
        midtransSnapToken: 'snap-token-abc',
        midtransOrderId: 'INV-2026-07-0001',
        paymentStatus: 'PENDING',
      },
    });

    expect(result).toEqual({
      snapToken: 'snap-token-abc',
      redirectUrl: 'https://app.sandbox.midtrans.com/snap/v2/vtweb/snap-token-abc',
      invoiceNumber: 'INV-2026-07-0001',
      amount: 150000,
    });
  });

  it('rounds a fractional amount before sending it to Midtrans', async () => {
    prismaMock.transaction.findUnique.mockResolvedValue(txRow({ amount: 150000.75 }));
    await createSnapToken('tx-1');
    const arg = vi.mocked(snap.createTransaction).mock.calls[0][0] as {
      transaction_details: { gross_amount: number };
      item_details: { price: number }[];
    };
    expect(arg.transaction_details.gross_amount).toBe(150001);
    expect(arg.item_details[0].price).toBe(150001);
  });

  it('throws NotFound when the transaction does not exist', async () => {
    prismaMock.transaction.findUnique.mockResolvedValue(null);
    await expect(createSnapToken('missing')).rejects.toThrow('Transaksi tidak ditemukan');
    expect(snap.createTransaction).not.toHaveBeenCalled();
  });

  it('refuses to charge an invoice that is already paid', async () => {
    prismaMock.transaction.findUnique.mockResolvedValue(txRow({ paymentStatus: 'SUCCESS' }));
    await expect(createSnapToken('tx-1')).rejects.toThrow('Tagihan ini sudah lunas');
    expect(snap.createTransaction).not.toHaveBeenCalled();
    expect(prismaMock.transaction.update).not.toHaveBeenCalled();
  });

  it('reuses an existing token while the invoice is still PENDING', async () => {
    prismaMock.transaction.findUnique.mockResolvedValue(
      txRow({ paymentStatus: 'PENDING', midtransSnapToken: 'old-token' }),
    );

    const result = await createSnapToken('tx-1');

    expect(result.snapToken).toBe('old-token');
    expect(result.amount).toBe(150000);
    expect(snap.createTransaction).not.toHaveBeenCalled();
    expect(prismaMock.transaction.update).not.toHaveBeenCalled();
  });

  it('issues a fresh token when a PENDING invoice has no stored token', async () => {
    prismaMock.transaction.findUnique.mockResolvedValue(
      txRow({ paymentStatus: 'PENDING', midtransSnapToken: null }),
    );
    const result = await createSnapToken('tx-1');
    expect(result.snapToken).toBe('snap-token-abc');
    expect(snap.createTransaction).toHaveBeenCalledTimes(1);
  });

  it('propagates a Midtrans failure without touching the row', async () => {
    vi.mocked(snap.createTransaction).mockRejectedValue(new Error('Midtrans 500'));
    await expect(createSnapToken('tx-1')).rejects.toThrow('Midtrans 500');
    expect(prismaMock.transaction.update).not.toHaveBeenCalled();
  });
});

describe('createOrGetPortalSnapToken', () => {
  it('creates the current-period invoice when none exists and returns a token', async () => {
    prismaMock.transaction.findFirst.mockResolvedValue(null);
    prismaMock.transaction.create.mockResolvedValue(
      txRow({ id: 'tx-new', invoiceNumber: 'INV-NEW', amount: 150000 }),
    );
    prismaMock.transaction.findUnique.mockResolvedValue(
      txRow({ id: 'tx-new', invoiceNumber: 'INV-NEW', amount: 150000 }),
    );

    const result = await createOrGetPortalSnapToken('cust-1');

    expect(prismaMock.customer.findUnique).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      include: { package: true },
    });
    expect(prismaMock.transaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        customerId: 'cust-1',
        amount: 150000,
      }),
    });
    expect(result.snapToken).toBe('snap-token-abc');
    expect(result.amount).toBe(150000);
  });

  it('reuses the existing invoice for the current period', async () => {
    prismaMock.transaction.findFirst.mockResolvedValue(txRow({ id: 'tx-existing' }));
    prismaMock.transaction.findUnique.mockResolvedValue(txRow({ id: 'tx-existing' }));

    await createOrGetPortalSnapToken('cust-1');

    expect(prismaMock.transaction.create).not.toHaveBeenCalled();
    expect(snap.createTransaction).toHaveBeenCalledTimes(1);
  });

  it('throws NotFound when the customer does not exist', async () => {
    prismaMock.customer.findUnique.mockResolvedValue(null);
    await expect(createOrGetPortalSnapToken('ghost')).rejects.toThrow(
      'Pelanggan tidak ditemukan',
    );
    expect(prismaMock.transaction.findFirst).not.toHaveBeenCalled();
  });

  it('propagates the already-paid guard from createSnapToken', async () => {
    prismaMock.transaction.findFirst.mockResolvedValue(txRow({ id: 'tx-paid' }));
    prismaMock.transaction.findUnique.mockResolvedValue(txRow({ paymentStatus: 'SUCCESS' }));
    await expect(createOrGetPortalSnapToken('cust-1')).rejects.toThrow('Tagihan ini sudah lunas');
  });
});
