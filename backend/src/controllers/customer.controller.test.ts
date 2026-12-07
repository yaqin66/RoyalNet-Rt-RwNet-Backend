import type { NextFunction, Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Tests for the Customer controller.
 *
 * The rules encoded here matter operationally:
 *   - the encrypted PPPoE password must never leave the API (`safeCustomer`);
 *   - a customer creation must reach the router when a router is configured,
 *     and must *not* block the HTTP response when Redis is down;
 *   - a customer with financial history may not be hard-deleted (409).
 *
 * Local fakes are used instead of `tests/integration/helpers` because that
 * module installs global `vi.mock` calls that would hide the real modules.
 */

const customerMock = {
  findMany: vi.fn(),
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
};
const packageMock = { findUnique: vi.fn() };
const routerMock = { findFirst: vi.fn() };
const mikrotikJobMock = { create: vi.fn(), update: vi.fn() };
const activityLogMock = { create: vi.fn() };

vi.mock('../config/prisma', () => ({
  prisma: {
    customer: customerMock,
    package: packageMock,
    mikrotikRouter: routerMock,
    mikrotikJob: mikrotikJobMock,
    activityLog: activityLogMock,
  },
}));
vi.mock('../jobs/queues/mikrotik.queue', () => ({ enqueueMikrotikJob: vi.fn() }));
vi.mock('../jobs/mikrotikJobRunner', () => ({
  executeMikrotikJob: vi.fn(),
  markJobDone: vi.fn(),
  markJobFailed: vi.fn(),
  markJobProcessing: vi.fn(),
}));

const {
  listCustomers,
  getCustomer,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  isolateCustomer,
  activateCustomer,
} = await import('./customer.controller');
const { enqueueMikrotikJob } = await import('../jobs/queues/mikrotik.queue');
const { executeMikrotikJob, markJobDone, markJobFailed, markJobProcessing } = await import(
  '../jobs/mikrotikJobRunner'
);
const { env } = await import('../config/env');

const originalFallbackRouter = env.MIKROTIK_FALLBACK_ROUTER_ID;
const originalQueueFallback = env.MIKROTIK_QUEUE_FALLBACK;
const originalIsolationProfile = env.ISOLATION_PROFILE_NAME;

function mockReq(overrides: Record<string, unknown> = {}): Request {
  return {
    body: {},
    params: { id: 'cust-1' },
    query: {},
    admin: { email: 'admin@isp.test' },
    ...overrides,
  } as unknown as Request;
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

const dbCustomer = {
  id: 'cust-1',
  packageId: 'pkg-1',
  routerId: 'router-1',
  name: 'Budi',
  pppoeUsername: 'budi',
  pppoePassword: 'encrypted-blob',
  status: 'ACTIVE',
};

beforeEach(() => {
  vi.clearAllMocks();
  env.MIKROTIK_FALLBACK_ROUTER_ID = originalFallbackRouter;
  env.MIKROTIK_QUEUE_FALLBACK = originalQueueFallback;
  env.ISOLATION_PROFILE_NAME = originalIsolationProfile;
  customerMock.findMany.mockResolvedValue([]);
  customerMock.findUnique.mockResolvedValue(dbCustomer);
  customerMock.create.mockResolvedValue(dbCustomer);
  customerMock.update.mockResolvedValue(dbCustomer);
  customerMock.delete.mockResolvedValue(dbCustomer);
  packageMock.findUnique.mockResolvedValue({ id: 'pkg-1', mikrotikProfileName: 'Paket_20M' });
  routerMock.findFirst.mockResolvedValue({ id: 'router-oldest' });
  mikrotikJobMock.create.mockResolvedValue({ id: 'job-1' });
  mikrotikJobMock.update.mockResolvedValue({});
  activityLogMock.create.mockResolvedValue({});
  vi.mocked(enqueueMikrotikJob).mockResolvedValue('bull-1');
  vi.mocked(executeMikrotikJob).mockResolvedValue(undefined);
  vi.mocked(markJobDone).mockResolvedValue(undefined);
  vi.mocked(markJobFailed).mockResolvedValue(undefined);
  vi.mocked(markJobProcessing).mockResolvedValue(undefined);
});

describe('listCustomers', () => {
  it('never leaks the encrypted PPPoE password', async () => {
    const res = mockRes();
    customerMock.findMany.mockResolvedValue([dbCustomer]);

    await listCustomers(mockReq(), res, next);

    const payload = res.json.mock.calls[0][0] as { data: Array<Record<string, unknown>> };
    expect(payload.data[0]).not.toHaveProperty('pppoePassword');
    expect(payload.data[0].pppoeUsername).toBe('budi');
  });

  it('applies status, package and search filters in one query', async () => {
    const res = mockRes();
    await listCustomers(
      mockReq({ query: { status: 'ISOLATED', packageId: 'pkg-1', search: 'budi' } }),
      res,
      next,
    );

    const args = customerMock.findMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      orderBy: unknown;
    };
    expect(args.where.status).toBe('ISOLATED');
    expect(args.where.packageId).toBe('pkg-1');
    expect(args.where.OR).toHaveLength(4);
    expect(args.orderBy).toEqual({ createdAt: 'desc' });
  });

  it('queries without filters when no query string is given', async () => {
    const res = mockRes();
    await listCustomers(mockReq(), res, next);

    const args = customerMock.findMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(args.where).toEqual({});
  });
});

describe('getCustomer', () => {
  it('returns the customer with its recent invoices', async () => {
    const res = mockRes();
    await getCustomer(mockReq(), res, next);

    expect(customerMock.findUnique).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      include: expect.objectContaining({
        transactions: expect.objectContaining({ take: 12 }),
      }),
    });
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: expect.objectContaining({ id: 'cust-1' }),
    });
  });

  it('answers 404 when the customer does not exist', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue(null);

    await getCustomer(mockReq(), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number; message: string };
    expect(err.statusCode).toBe(404);
    expect(err.message).toBe('Pelanggan tidak ditemukan');
  });
});


describe('createCustomer', () => {
  const body = {
    packageId: 'pkg-1',
    routerId: 'router-1',
    name: 'Budi',
    phoneNumber: '0812',
    address: 'Jl. Mawar',
    odpName: 'ODP-1',
    odpPort: 3,
    opticalPower: '-20dBm',
    pppoeUsername: 'budi',
    pppoePassword: 'plain-secret',
    status: 'ACTIVE',
    dueDate: 10,
  };

  it('stores the PPPoE password encrypted, never in clear text', async () => {
    const res = mockRes();
    await createCustomer(mockReq({ body }), res, next);

    const args = customerMock.create.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(args.data.pppoePassword).toBeDefined();
    expect(args.data.pppoePassword).not.toBe('plain-secret');
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('queues the CREATE_SECRET router job for the chosen router', async () => {
    const res = mockRes();
    await createCustomer(mockReq({ body }), res, next);

    expect(mikrotikJobMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        jobType: 'CREATE_SECRET',
        customerId: 'cust-1',
        routerId: 'router-1',
        payload: expect.objectContaining({
          username: 'budi',
          profile: 'Paket_20M',
          reason: 'NEW_CUSTOMER',
        }),
      }),
    });
    expect(enqueueMikrotikJob).toHaveBeenCalled();
  });

  it('never persists the plaintext PPPoE password in the job payload', async () => {
    const res = mockRes();
    await createCustomer(mockReq({ body }), res, next);

    const args = mikrotikJobMock.create.mock.calls[0][0] as { data: { payload: unknown } };
    expect(JSON.stringify(args.data.payload)).not.toContain('plain-secret');
    expect(args.data.payload).not.toHaveProperty('password');
  });

  it('rejects an unknown package with 400', async () => {
    const res = mockRes();
    packageMock.findUnique.mockResolvedValue(null);

    await createCustomer(mockReq({ body }), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(400);
    expect(customerMock.create).not.toHaveBeenCalled();
  });

  it('falls back to the oldest router when none is provided', async () => {
    const res = mockRes();
    const { routerId: _ignored, ...noRouter } = body;

    await createCustomer(mockReq({ body: noRouter }), res, next);

    expect(routerMock.findFirst).toHaveBeenCalled();
    const args = customerMock.create.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(args.data.routerId).toBe('router-oldest');
  });

  it('creates the customer without a router when none exists at all', async () => {
    const res = mockRes();
    routerMock.findFirst.mockResolvedValue(null);
    const { routerId: _ignored, ...noRouter } = body;

    await createCustomer(mockReq({ body: noRouter }), res, next);

    const args = customerMock.create.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(args.data.routerId).toBeUndefined();
    expect(mikrotikJobMock.create).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('skips the router job when syncRouter is boolean false', async () => {
    const res = mockRes();
    // The integration test suite calls the controller with a real boolean.
    await createCustomer(mockReq({ body, query: { syncRouter: false } }), res, next);

    expect(customerMock.create).toHaveBeenCalled();
    expect(mikrotikJobMock.create).not.toHaveBeenCalled();
    expect(enqueueMikrotikJob).not.toHaveBeenCalled();
  });

  it('still syncs for the string "false" (query params arrive as strings)', async () => {
    const res = mockRes();
    await createCustomer(mockReq({ body, query: { syncRouter: 'false' } }), res, next);

    // Documented behaviour: only a real boolean disables the router sync.
    expect(mikrotikJobMock.create).toHaveBeenCalled();
  });

  it('writes the audit entry with the acting admin', async () => {
    const res = mockRes();
    await createCustomer(mockReq({ body }), res, next);

    expect(activityLogMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actor: 'admin@isp.test',
        action: 'CREATE_CUSTOMER',
        entity: 'Customer',
        entityId: 'cust-1',
      }),
    });
  });

  it('still responds 201 when the router queue is unavailable', async () => {
    const res = mockRes();
    vi.mocked(enqueueMikrotikJob).mockRejectedValue(new Error('redis down'));

    await createCustomer(mockReq({ body }), res, next);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(next).not.toHaveBeenCalled();
  });

  it('records the failure on the job row when the router queue is down', async () => {
    const res = mockRes();
    vi.mocked(enqueueMikrotikJob).mockRejectedValue(new Error('redis down'));

    await createCustomer(mockReq({ body }), res, next);

    expect(mikrotikJobMock.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { lastError: 'redis down' },
    });
  });

describe('updateCustomer', () => {
  it('re-encrypts the password only when a new one is supplied', async () => {
    const res = mockRes();
    await updateCustomer(
      mockReq({ body: { name: 'Budi Baru' }, params: { id: 'cust-1' } }),
      res,
      next,
    );

    const args = customerMock.update.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(args.data.name).toBe('Budi Baru');
    expect(args.data).not.toHaveProperty('pppoePassword');
  });

  it('encrypts a replacement password', async () => {
    const res = mockRes();
    await updateCustomer(
      mockReq({ body: { pppoePassword: 'new-secret' }, params: { id: 'cust-1' } }),
      res,
      next,
    );

    const args = customerMock.update.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(args.data.pppoePassword).toBeDefined();
    expect(args.data.pppoePassword).not.toBe('new-secret');
  });

  it('answers 404 for an unknown customer', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue(null);

    await updateCustomer(mockReq({ body: { name: 'X' } }), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(404);
  });

  it('queues a profile change when the package changes', async () => {
    const res = mockRes();
    packageMock.findUnique.mockResolvedValue({ id: 'pkg-2', mikrotikProfileName: 'Paket_50M' });
    customerMock.update.mockResolvedValue({
      ...dbCustomer,
      packageId: 'pkg-2',
      routerId: 'router-1',
    });

    await updateCustomer(mockReq({ body: { packageId: 'pkg-2' } }), res, next);

    expect(mikrotikJobMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        jobType: 'SET_PROFILE_AND_DISCONNECT',
        routerId: 'router-1',
        payload: expect.objectContaining({ profile: 'Paket_50M', reason: 'PACKAGE_CHANGE' }),
      }),
    });
  });

  it('does not touch the router when the package is unchanged', async () => {
    const res = mockRes();
    await updateCustomer(mockReq({ body: { packageId: 'pkg-1' } }), res, next);

    expect(packageMock.findUnique).not.toHaveBeenCalled();
    expect(mikrotikJobMock.create).not.toHaveBeenCalled();
  });

  it('rejects a package change to an unknown package', async () => {
    const res = mockRes();
    packageMock.findUnique.mockResolvedValue(null);

    await updateCustomer(mockReq({ body: { packageId: 'ghost' } }), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(400);
    expect(customerMock.update).not.toHaveBeenCalled();
  });

  it('writes an UPDATE_CUSTOMER audit entry', async () => {
    const res = mockRes();
    await updateCustomer(mockReq({ body: { name: 'Budi' } }), res, next);

    expect(activityLogMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'UPDATE_CUSTOMER', entityId: 'cust-1' }),
    });
  });
});


describe('deleteCustomer', () => {
  it('soft-deletes a customer that still has transactions', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue({
      ...dbCustomer,
      _count: { transactions: 3 },
    });

    await deleteCustomer(mockReq(), res, next);

    expect(customerMock.update).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      data: { status: 'INACTIVE' },
      include: expect.anything(),
    });
    expect(customerMock.delete).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Pelanggan dinonaktifkan karena masih memiliki riwayat transaksi',
      }),
    );
  });

  it('refuses a hard delete when financial history exists', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue({
      ...dbCustomer,
      _count: { transactions: 3 },
    });

    await deleteCustomer(mockReq({ query: { mode: 'hard' } }), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number; message: string };
    expect(err.statusCode).toBe(409);
    expect(err.message).toContain('riwayat transaksi');
    expect(customerMock.delete).not.toHaveBeenCalled();
  });

  it('hard-deletes a customer with no transactions', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue({
      ...dbCustomer,
      _count: { transactions: 0 },
    });

    await deleteCustomer(mockReq(), res, next);

    expect(customerMock.delete).toHaveBeenCalledWith({ where: { id: 'cust-1' } });
    expect(res.json).toHaveBeenCalledWith({ success: true, message: 'Pelanggan dihapus' });
  });

  it('answers 404 for an unknown customer', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue(null);

    await deleteCustomer(mockReq(), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(404);
  });

  it('audits a soft delete as a deactivation', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue({ ...dbCustomer, _count: { transactions: 1 } });

    await deleteCustomer(mockReq(), res, next);

    expect(activityLogMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'DEACTIVATE_CUSTOMER' }),
    });
  });

  it('audits a hard delete as a deletion', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue({ ...dbCustomer, _count: { transactions: 0 } });

    await deleteCustomer(mockReq(), res, next);

    expect(activityLogMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'DELETE_CUSTOMER', entityId: 'cust-1' }),
    });
  });
});


describe('isolateCustomer', () => {
  it('sets the status and pushes the isolation profile to the router', async () => {
    const res = mockRes();
    await isolateCustomer(mockReq(), res, next);

    expect(customerMock.update).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      data: { status: 'ISOLATED' },
    });
    expect(mikrotikJobMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        jobType: 'SET_PROFILE_AND_DISCONNECT',
        routerId: 'router-1',
        payload: expect.objectContaining({
          username: 'budi',
          profile: env.ISOLATION_PROFILE_NAME,
          reason: 'MANUAL',
        }),
      }),
    });
  });

  it('falls back to the oldest router when the customer has none', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue({ ...dbCustomer, routerId: null });

    await isolateCustomer(mockReq(), res, next);

    expect(routerMock.findFirst).toHaveBeenCalled();
    expect(mikrotikJobMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ routerId: 'router-oldest' }),
    });
  });

  it('refuses to isolate when no router is reachable', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue({ ...dbCustomer, routerId: null });
    routerMock.findFirst.mockResolvedValue(null);

    await isolateCustomer(mockReq(), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number; message: string };
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe('Tidak ada router aktif untuk pelanggan ini');
    expect(customerMock.update).not.toHaveBeenCalled();
  });

  it('allows a DB-only isolation when syncRouter is false', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue({ ...dbCustomer, routerId: null });
    routerMock.findFirst.mockResolvedValue(null);

    await isolateCustomer(mockReq({ query: { syncRouter: false } }), res, next);

    expect(customerMock.update).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      data: { status: 'ISOLATED' },
    });
    expect(mikrotikJobMock.create).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown customer', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue(null);

    await isolateCustomer(mockReq(), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(404);
  });

  it('audits the isolation', async () => {
    const res = mockRes();
    await isolateCustomer(mockReq(), res, next);

    expect(activityLogMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'ISOLATE_CUSTOMER', entityId: 'cust-1' }),
    });
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: 'Pelanggan budi diisolir',
    });
  });
});

describe('activateCustomer', () => {
  it('restores the package profile on the router', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue({
      ...dbCustomer,
      package: { mikrotikProfileName: 'Paket_20M' },
    });

    await activateCustomer(mockReq(), res, next);

    expect(customerMock.update).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      data: { status: 'ACTIVE' },
    });
    expect(mikrotikJobMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        jobType: 'SET_PROFILE_AND_DISCONNECT',
        payload: expect.objectContaining({
          profile: 'Paket_20M',
          reason: 'MANUAL_ACTIVATE',
        }),
      }),
    });
  });

  it('loads the package relation to know which profile to restore', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue({
      ...dbCustomer,
      package: { mikrotikProfileName: 'Paket_20M' },
    });

    await activateCustomer(mockReq(), res, next);

    expect(customerMock.findUnique).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      include: { package: true },
    });
  });

  it('refuses to activate when no router is reachable', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue({ ...dbCustomer, routerId: null });
    routerMock.findFirst.mockResolvedValue(null);

    await activateCustomer(mockReq(), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(400);
  });

  it('audits the reactivation', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue({
      ...dbCustomer,
      package: { mikrotikProfileName: 'Paket_20M' },
    });

    await activateCustomer(mockReq(), res, next);

    expect(activityLogMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'ACTIVATE_CUSTOMER', entityId: 'cust-1' }),
    });
  });

  it('answers 404 for an unknown customer', async () => {
    const res = mockRes();
    customerMock.findUnique.mockResolvedValue(null);

    await activateCustomer(mockReq(), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(404);
  });
});

});
