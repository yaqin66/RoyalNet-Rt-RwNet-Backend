import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Tests for the Midtrans server-to-server webhook.
 *
 * This is the only endpoint an *unauthenticated* third party can reach, so the
 * contract under test is security-first:
 *
 *   1. A notification whose `signature_key` does not match
 *      sha512(order_id + status_code + gross_amount + serverKey) must be
 *      rejected with 403 and must not touch the database at all.
 *   2. A settlement delivered twice must apply the transition exactly once
 *      (idempotency), otherwise the customer is reactivated twice and two
 *      MikroTik jobs are queued for one payment.
 *   3. An unknown order id must be acknowledged with 200 so Midtrans stops
 *      retrying, but nothing may be written.
 *
 * Like the other unit tests in this folder the file defines its own fakes
 * instead of importing `tests/integration/helpers`, because that module
 * registers global `vi.mock` calls which would hide the real modules here.
 */

const transactionMock = {
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  update: vi.fn(),
};
const customerMock = { update: vi.fn() };
const mikrotikJobMock = { create: vi.fn(), update: vi.fn() };
const activityLogMock = { create: vi.fn() };

vi.mock('../config/prisma', () => ({
  prisma: {
    transaction: transactionMock,
    customer: customerMock,
    mikrotikJob: mikrotikJobMock,
    activityLog: activityLogMock,
  },
}));
vi.mock('../jobs/queues/mikrotik.queue', () => ({ enqueueMikrotikJob: vi.fn() }));

const { midtransCallback } = await import('./webhook.controller');
const { enqueueMikrotikJob } = await import('../jobs/queues/mikrotik.queue');
const { env } = await import('../config/env');

const SERVER_KEY = 'test-midtrans-server-key';

/** Build the signature Midtrans would send for a given notification. */
function sign(orderId: string, statusCode: string, grossAmount: string): string {
  return crypto
    .createHash('sha512')
    .update(`${orderId}${statusCode}${grossAmount}${SERVER_KEY}`)
    .digest('hex');
}

interface NotificationOverrides {
  order_id?: string;
  status_code?: string;
  gross_amount?: string;
  signature_key?: string;
  transaction_status?: string;
  payment_type?: string;
}

function notification(overrides: NotificationOverrides = {}) {
  const orderId = overrides.order_id ?? 'INV/202601/0001';
  const statusCode = overrides.status_code ?? '200';
  const grossAmount = overrides.gross_amount ?? '350000.00';
  return {
    order_id: orderId,
    status_code: statusCode,
    gross_amount: grossAmount,
    signature_key: overrides.signature_key ?? sign(orderId, statusCode, grossAmount),
    transaction_status: overrides.transaction_status ?? 'settlement',
    payment_type: overrides.payment_type ?? 'bank_transfer',
  };
}

function mockReq(body: unknown): Request {
  return { body } as unknown as Request;
}

function mockRes() {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response & {
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
  };
}

const next = vi.fn() as unknown as NextFunction;

const settledTx = {
  id: 'tx-1',
  customerId: 'cust-1',
  paymentMethod: 'MIDTRANS',
  customer: {
    routerId: 'router-1',
    pppoeUsername: 'budi',
    package: { mikrotikProfileName: 'Paket_20M' },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  env.MIDTRANS_SERVER_KEY = SERVER_KEY;
  transactionMock.findUnique.mockResolvedValue(settledTx);
  transactionMock.updateMany.mockResolvedValue({ count: 1 });
  transactionMock.update.mockResolvedValue({});
  customerMock.update.mockResolvedValue({});
  mikrotikJobMock.create.mockResolvedValue({ id: 'job-1' });
  mikrotikJobMock.update.mockResolvedValue({});
  activityLogMock.create.mockResolvedValue({});
  vi.mocked(enqueueMikrotikJob).mockResolvedValue('bull-1');
});

describe('midtransCallback - signature verification', () => {
  it('accepts a correctly signed settlement', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification()), res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true });
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects a forged signature with 403 and never reads the database', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification({ signature_key: 'f'.repeat(128) })), res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      message: 'Signature tidak valid',
    });
    expect(transactionMock.findUnique).not.toHaveBeenCalled();
    expect(activityLogMock.create).not.toHaveBeenCalled();
    expect(enqueueMikrotikJob).not.toHaveBeenCalled();
  });

  it('rejects a signature computed with the wrong server key', async () => {
    const res = mockRes();
    const orderId = 'INV/202601/0002';
    const forged = crypto
      .createHash('sha512')
      .update(`${orderId}200350000.00not-the-real-key`)
      .digest('hex');

    await midtransCallback(
      mockReq(notification({ order_id: orderId, signature_key: forged })),
      res,
      next,
    );

    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('rejects when the amount is tampered with after signing', async () => {
    const res = mockRes();
    const payload = notification();
    // Attacker lowers the amount but keeps the signature of the real amount.
    payload.gross_amount = '1000.00';

    await midtransCallback(mockReq(payload), res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(transactionMock.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a signature that is not hex of the expected length', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification({ signature_key: 'abc' })), res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(transactionMock.findUnique).not.toHaveBeenCalled();
  });

  it('rejects an empty signature', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification({ signature_key: '' })), res, next);

    expect(res.status).toHaveBeenCalledWith(403);
  });
});

describe('midtransCallback - unknown order', () => {
  it('acknowledges an unknown order with 200 and writes nothing', async () => {
    const res = mockRes();
    transactionMock.findUnique.mockResolvedValue(null);

    await midtransCallback(mockReq(notification()), res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: 'Order tidak dikenal, diabaikan',
    });
    expect(transactionMock.updateMany).not.toHaveBeenCalled();
    expect(activityLogMock.create).not.toHaveBeenCalled();
    expect(enqueueMikrotikJob).not.toHaveBeenCalled();
  });
});


describe('midtransCallback - settlement', () => {
  it('claims the settlement atomically and reactivates the customer', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification()), res, next);

    expect(transactionMock.updateMany).toHaveBeenCalledWith({
      where: { id: 'tx-1', paymentStatus: { not: 'SUCCESS' } },
      data: expect.objectContaining({
        paymentStatus: 'SUCCESS',
        invoiceStatus: 'PAID',
        paymentMethod: 'bank_transfer',
      }),
    });
    expect(customerMock.update).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      data: { status: 'ACTIVE' },
    });
  });

  it('enqueues the router reactivation job for the customer router', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification()), res, next);

    expect(mikrotikJobMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        jobType: 'SET_PROFILE_AND_DISCONNECT',
        customerId: 'cust-1',
        routerId: 'router-1',
        payload: expect.objectContaining({
          username: 'budi',
          profile: 'Paket_20M',
          reason: 'PAYMENT_SETTLED',
        }),
      }),
    });
    expect(enqueueMikrotikJob).toHaveBeenCalledWith(
      expect.objectContaining({
        jobRecordId: 'job-1',
        jobType: 'SET_PROFILE_AND_DISCONNECT',
        routerId: 'router-1',
        username: 'budi',
        profile: 'Paket_20M',
      }),
    );
    expect(mikrotikJobMock.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { bullJobId: 'bull-1' },
    });
  });

  it('falls back to the stored payment method when Midtrans omits it', async () => {
    const res = mockRes();
    const payload = notification();
    delete (payload as { payment_type?: string }).payment_type;

    await midtransCallback(mockReq(payload), res, next);

    expect(transactionMock.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paymentMethod: 'MIDTRANS' }),
      }),
    );
  });

  it('skips the router job when the customer has no router', async () => {
    const res = mockRes();
    transactionMock.findUnique.mockResolvedValue({
      ...settledTx,
      customer: { ...settledTx.customer, routerId: null },
    });

    await midtransCallback(mockReq(notification()), res, next);

    expect(customerMock.update).toHaveBeenCalled();
    expect(mikrotikJobMock.create).not.toHaveBeenCalled();
    expect(enqueueMikrotikJob).not.toHaveBeenCalled();
  });

  it('is idempotent: a duplicate settlement does not reactivate twice', async () => {
    const res = mockRes();
    transactionMock.updateMany.mockResolvedValue({ count: 0 });

    await midtransCallback(mockReq(notification()), res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: 'Sudah diproses sebelumnya',
    });
    expect(customerMock.update).not.toHaveBeenCalled();
    expect(mikrotikJobMock.create).not.toHaveBeenCalled();
    expect(enqueueMikrotikJob).not.toHaveBeenCalled();
    expect(activityLogMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'PAYMENT_CALLBACK_DUPLICATE' }),
    });
  });

  it('treats "capture" as settled too', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification({ transaction_status: 'capture' })), res, next);

    expect(transactionMock.updateMany).toHaveBeenCalled();
    expect(customerMock.update).toHaveBeenCalled();
  });

  it('uses a null bull job id when the queue returns nothing', async () => {
    const res = mockRes();
    vi.mocked(enqueueMikrotikJob).mockResolvedValue(undefined as never);

    await midtransCallback(mockReq(notification()), res, next);

    expect(mikrotikJobMock.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { bullJobId: null },
    });
  });
});


describe('midtransCallback - other statuses', () => {
  it('marks a pending notification as PENDING without reactivating', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification({ transaction_status: 'pending' })), res, next);

    expect(transactionMock.update).toHaveBeenCalledWith({
      where: { id: 'tx-1' },
      data: { paymentStatus: 'PENDING', paymentMethod: 'bank_transfer' },
    });
    expect(customerMock.update).not.toHaveBeenCalled();
  });

  it('keeps the stored payment method when a pending notification omits it', async () => {
    const res = mockRes();
    const payload = notification({ transaction_status: 'pending' });
    delete (payload as { payment_type?: string }).payment_type;

    await midtransCallback(mockReq(payload), res, next);

    expect(transactionMock.update).toHaveBeenCalledWith({
      where: { id: 'tx-1' },
      data: { paymentStatus: 'PENDING', paymentMethod: 'MIDTRANS' },
    });
  });

  it('marks an expired notification as EXPIRED and unpaid', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification({ transaction_status: 'expire' })), res, next);

    expect(transactionMock.update).toHaveBeenCalledWith({
      where: { id: 'tx-1' },
      data: { paymentStatus: 'EXPIRED', invoiceStatus: 'UNPAID' },
    });
  });

  it('treats "cancel" the same as "expire"', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification({ transaction_status: 'cancel' })), res, next);

    expect(transactionMock.update).toHaveBeenCalledWith({
      where: { id: 'tx-1' },
      data: { paymentStatus: 'EXPIRED', invoiceStatus: 'UNPAID' },
    });
  });

  it('marks a denied notification as FAILED', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification({ transaction_status: 'deny' })), res, next);

    expect(transactionMock.update).toHaveBeenCalledWith({
      where: { id: 'tx-1' },
      data: { paymentStatus: 'FAILED' },
    });
  });

  it('does not touch the transaction for an unrecognised status', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification({ transaction_status: 'refund' })), res, next);

    expect(transactionMock.update).not.toHaveBeenCalled();
    expect(transactionMock.updateMany).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('always writes the audit entry for a known order', async () => {
    const res = mockRes();
    await midtransCallback(mockReq(notification()), res, next);

    expect(activityLogMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actor: 'system:midtrans',
        action: 'PAYMENT_CALLBACK',
        entity: 'Transaction',
        entityId: 'tx-1',
      }),
    });
  });
});

describe('midtransCallback - failure handling', () => {
  it('forwards a database failure to the error handler', async () => {
    const res = mockRes();
    transactionMock.findUnique.mockRejectedValue(new Error('db down'));

    await midtransCallback(mockReq(notification()), res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(res.status).not.toHaveBeenCalled();
  });
});
