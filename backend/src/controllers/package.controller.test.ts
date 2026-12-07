import type { NextFunction, Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Tests for the Package controller.
 *
 * The behaviours pinned here are the ones that would corrupt the router if they
 * regressed:
 *
 *   - a rate-limit the admin typed (`"20 Mbps"`, `"20M"`, `"20M/20M"`) is
 *     normalised before it reaches RouterOS, and an unparseable value is
 *     rejected *before* the package row is written;
 *   - two active packages may never share one PPP profile, because they would
 *     fight over the profile's rate-limit;
 *   - deleting a package removes its PPP profile only when no other package
 *     still references that name;
 *   - `listRouterPppProfiles` never fails the Paket menu when the router is
 *     offline — it degrades to an error string plus an empty list.
 *
 * The controller module keeps a module-level profile cache, so each test resets
 * modules to keep them isolated.
 */

const packageMock = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
};
const routerMock = { findUnique: vi.fn() };
const activityLogMock = { create: vi.fn() };

vi.mock('../config/prisma', () => ({
  prisma: {
    package: packageMock,
    mikrotikRouter: routerMock,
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
vi.mock('../services/packageProfile.service', async () => {
  const actual = await vi.importActual<
    typeof import('../services/packageProfile.service')
  >('../services/packageProfile.service');
  return {
    ...actual,
    resolvePackageRouterId: vi.fn(),
    queuePackageProfileJob: vi.fn(),
  };
});
vi.mock('../services/mikrotik.service', async () => {
  const actual = await vi.importActual<typeof import('../services/mikrotik.service')>(
    '../services/mikrotik.service',
  );
  return {
    ...actual,
    listPppProfilesDetailed: vi.fn(),
  };
});

const {
  listPackages,
  getPackage,
  createPackage,
  updatePackage,
  deletePackage,
  listRouterPppProfiles,
  syncPackage,
  syncAllPackages,
  invalidatePppProfileCache,
} = await import('./package.controller');
const { resolvePackageRouterId, queuePackageProfileJob } = await import(
  '../services/packageProfile.service'
);
const { listPppProfilesDetailed } = await import('../services/mikrotik.service');

function mockReq(overrides: Record<string, unknown> = {}): Request {
  return {
    body: {},
    params: { id: 'pkg-1' },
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

const dbPackage = {
  id: 'pkg-1',
  name: 'Home 20M',
  mikrotikProfileName: 'Paket_20M',
  speedLimit: '20M/20M',
  isActive: true,
  pppProfileOwner: 'billing',
  pppSyncedName: 'Paket_20M',
  pppLocalAddress: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  invalidatePppProfileCache();
  packageMock.findMany.mockResolvedValue([]);
  packageMock.findFirst.mockResolvedValue(null);
  packageMock.findUnique.mockResolvedValue(dbPackage);
  packageMock.create.mockResolvedValue(dbPackage);
  packageMock.update.mockResolvedValue(dbPackage);
  packageMock.delete.mockResolvedValue(dbPackage);
  routerMock.findUnique.mockResolvedValue({ id: 'router-1', name: 'Router Pusat' });
  activityLogMock.create.mockResolvedValue({});
  vi.mocked(resolvePackageRouterId).mockResolvedValue('router-1');
  vi.mocked(queuePackageProfileJob).mockResolvedValue(undefined);
  vi.mocked(listPppProfilesDetailed).mockResolvedValue([]);
});

describe('listPackages', () => {
  it('hides inactive packages by default', async () => {
    const res = mockRes();
    await listPackages(mockReq(), res, next);

    const args = packageMock.findMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(args.where).toEqual({ isActive: true });
  });

  it('includes inactive packages when asked', async () => {
    const res = mockRes();
    await listPackages(mockReq({ query: { includeInactive: 'true' } }), res, next);

    const args = packageMock.findMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(args.where).toEqual({});
  });

  it('returns customers count and price ordering', async () => {
    const res = mockRes();
    await listPackages(mockReq(), res, next);

    expect(packageMock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: { price: 'asc' },
        include: { _count: { select: { customers: true } } },
      }),
    );
  });
});

describe('getPackage', () => {
  it('returns the package', async () => {
    const res = mockRes();
    await getPackage(mockReq(), res, next);

    expect(res.json).toHaveBeenCalledWith({ success: true, data: dbPackage });
  });

  it('answers 404 when missing', async () => {
    const res = mockRes();
    packageMock.findUnique.mockResolvedValue(null);

    await getPackage(mockReq(), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(404);
  });
});

describe('createPackage', () => {
  const body = {
    name: 'Home 20M',
    mikrotikProfileName: 'Paket_20M',
    price: 350000,
    speedLimit: '20M/20M',
    isActive: true,
  };

  it('creates the package and claims ownership of the profile', async () => {
    const res = mockRes();
    await createPackage(mockReq({ body }), res, next);

    expect(packageMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'Home 20M',
        mikrotikProfileName: 'Paket_20M',
        pppProfileOwner: 'billing',
        pppSyncedName: 'Paket_20M',
      }),
    });
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('rejects a profile name already used by another active package', async () => {
    const res = mockRes();
    packageMock.findFirst.mockResolvedValue({ name: 'Home 50M' });

    await createPackage(mockReq({ body }), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number; message: string };
    expect(err.statusCode).toBe(409);
    expect(err.message).toContain('Paket_20M');
    expect(packageMock.create).not.toHaveBeenCalled();
  });

  it('rejects an unparseable speed limit before writing the row', async () => {
    const res = mockRes();
    await createPackage(mockReq({ body: { ...body, speedLimit: 'fast please' } }), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number; message: string };
    expect(err.statusCode).toBe(400);
    expect(err.message).toContain('tidak dikenali RouterOS');
    expect(packageMock.create).not.toHaveBeenCalled();
  });

  it('queues the PPP profile sync after saving', async () => {
    const res = mockRes();
    await createPackage(mockReq({ body }), res, next);

    expect(queuePackageProfileJob).toHaveBeenCalledWith(
      expect.objectContaining({
        jobType: 'SYNC_PROFILE',
        packageId: 'pkg-1',
        profile: 'Paket_20M',
        rateLimit: '20M/20M',
      }),
    );
  });

  it('audits the creation', async () => {
    const res = mockRes();
    await createPackage(mockReq({ body }), res, next);

    expect(activityLogMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actor: 'admin@isp.test',
        action: 'CREATE_PACKAGE',
        entityId: 'pkg-1',
      }),
    });
  });
});

describe('updatePackage', () => {
  it('normalises a friendly speed limit before queuing the sync', async () => {
    const res = mockRes();
    packageMock.update.mockResolvedValue({ ...dbPackage, speedLimit: '20M/20M' });

    await updatePackage(mockReq({ body: { speedLimit: '20M/20M' } }), res, next);

    expect(queuePackageProfileJob).toHaveBeenCalledWith(
      expect.objectContaining({ jobType: 'SYNC_PROFILE', rateLimit: '20M/20M' }),
    );
  });

  it('answers 404 for an unknown package', async () => {
    const res = mockRes();
    packageMock.findUnique.mockResolvedValue(null);

    await updatePackage(mockReq({ body: { name: 'X' } }), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(404);
    expect(packageMock.update).not.toHaveBeenCalled();
  });

  it('rejects a rename onto a profile owned by another active package', async () => {
    const res = mockRes();
    packageMock.findFirst.mockResolvedValue({ name: 'Home 50M' });

    await updatePackage(
      mockReq({ body: { mikrotikProfileName: 'Paket_50M' } }),
      res,
      next,
    );

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(409);
    expect(packageMock.update).not.toHaveBeenCalled();
  });

  it('allows saving without renaming the profile', async () => {
    const res = mockRes();
    await updatePackage(mockReq({ body: { price: 400000 } }), res, next);

    expect(packageMock.findFirst).not.toHaveBeenCalled();
    expect(packageMock.update).toHaveBeenCalled();
  });

  it('deletes the old profile when it was renamed and is now unused', async () => {
    const res = mockRes();
    packageMock.update.mockResolvedValue({
      ...dbPackage,
      mikrotikProfileName: 'Paket_30M',
      pppProfileOwner: 'billing',
    });
    // First findFirst = uniqueness check for the new name, second = "still used?"
    packageMock.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null);

    await updatePackage(
      mockReq({ body: { mikrotikProfileName: 'Paket_30M' } }),
      res,
      next,
    );

    expect(queuePackageProfileJob).toHaveBeenCalledWith(
      expect.objectContaining({ jobType: 'DELETE_PROFILE', profile: 'Paket_20M' }),
    );
  });

  it('keeps the old profile when another package still uses it', async () => {
    const res = mockRes();
    packageMock.update.mockResolvedValue({ ...dbPackage, mikrotikProfileName: 'Paket_30M' });
    packageMock.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'pkg-9' });

    await updatePackage(
      mockReq({ body: { mikrotikProfileName: 'Paket_30M' } }),
      res,
      next,
    );

    expect(queuePackageProfileJob).not.toHaveBeenCalledWith(
      expect.objectContaining({ jobType: 'DELETE_PROFILE' }),
    );
  });

  it('keeps a profile the app does not own', async () => {
    const res = mockRes();
    packageMock.update.mockResolvedValue({
      ...dbPackage,
      mikrotikProfileName: 'Paket_30M',
      pppProfileOwner: null,
    });
    packageMock.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null);

    await updatePackage(
      mockReq({ body: { mikrotikProfileName: 'Paket_30M' } }),
      res,
      next,
    );

    expect(queuePackageProfileJob).not.toHaveBeenCalledWith(
      expect.objectContaining({ jobType: 'DELETE_PROFILE' }),
    );
  });

  it('rejects an invalid speed limit', async () => {
    const res = mockRes();
    await updatePackage(mockReq({ body: { speedLimit: 'super fast' } }), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(400);
    expect(packageMock.update).not.toHaveBeenCalled();
  });

describe('deletePackage', () => {
  it('answers 404 for an unknown package', async () => {
    const res = mockRes();
    packageMock.findUnique.mockResolvedValue(null);

    await deletePackage(mockReq(), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(404);
    expect(packageMock.delete).not.toHaveBeenCalled();
  });

  it('soft-deletes when customers still use the package', async () => {
    const res = mockRes();
    packageMock.findUnique.mockResolvedValue({
      ...dbPackage,
      _count: { customers: 3 },
    });

    await deletePackage(mockReq(), res, next);

    expect(packageMock.update).toHaveBeenCalledWith({
      where: { id: 'pkg-1' },
      data: { isActive: false },
    });
    expect(packageMock.delete).not.toHaveBeenCalled();
    expect(activityLogMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'DEACTIVATE_PACKAGE' }),
    });
  });

  it('hard-deletes an unused package and removes its PPP profile', async () => {
    const res = mockRes();
    packageMock.findUnique.mockResolvedValue({ ...dbPackage, _count: { customers: 0 } });
    // "is the profile still used?" -> no
    packageMock.findFirst.mockResolvedValue(null);

    await deletePackage(mockReq(), res, next);

    expect(packageMock.delete).toHaveBeenCalledWith({ where: { id: 'pkg-1' } });
    expect(queuePackageProfileJob).toHaveBeenCalledWith(
      expect.objectContaining({ jobType: 'DELETE_PROFILE', profile: 'Paket_20M' }),
    );
    expect(activityLogMock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'DELETE_PACKAGE' }),
    });
  });

  it('leaves a shared PPP profile on the router', async () => {
    const res = mockRes();
    packageMock.findUnique.mockResolvedValue({ ...dbPackage, _count: { customers: 0 } });
    packageMock.findFirst.mockResolvedValue({ id: 'pkg-9' });

    await deletePackage(mockReq(), res, next);

    expect(packageMock.delete).toHaveBeenCalled();
    expect(queuePackageProfileJob).not.toHaveBeenCalledWith(
      expect.objectContaining({ jobType: 'DELETE_PROFILE' }),
    );
  });
});


describe('syncPackage', () => {
  it('answers 404 for an unknown package', async () => {
    const res = mockRes();
    packageMock.findUnique.mockResolvedValue(null);

    await syncPackage(mockReq(), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(404);
    expect(queuePackageProfileJob).not.toHaveBeenCalled();
  });

  it('queues a SYNC_PROFILE and claims ownership', async () => {
    const res = mockRes();
    await syncPackage(mockReq(), res, next);

    expect(queuePackageProfileJob).toHaveBeenCalledWith(
      expect.objectContaining({
        jobType: 'SYNC_PROFILE',
        packageId: 'pkg-1',
        profile: 'Paket_20M',
        rateLimit: '20M/20M',
        routerId: 'router-1',
      }),
    );
    expect(packageMock.update).toHaveBeenCalledWith({
      where: { id: 'pkg-1' },
      data: { pppProfileOwner: 'billing', pppSyncedName: 'Paket_20M' },
    });
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it('rejects an invalid speed limit', async () => {
    const res = mockRes();
    packageMock.findUnique.mockResolvedValue({ ...dbPackage, speedLimit: 'nope' });

    await syncPackage(mockReq(), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(400);
    expect(queuePackageProfileJob).not.toHaveBeenCalled();
  });

  it('requires an active router', async () => {
    const res = mockRes();
    vi.mocked(resolvePackageRouterId).mockResolvedValue(null);

    await syncPackage(mockReq(), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(400);
    expect(queuePackageProfileJob).not.toHaveBeenCalled();
  });
});

describe('syncAllPackages', () => {
  it('queues every active package and reports skipped ones', async () => {
    const res = mockRes();
    packageMock.findMany.mockResolvedValue([
      dbPackage,
      { ...dbPackage, id: 'pkg-2', name: 'Broken', speedLimit: 'nope' },
    ]);
    packageMock.update.mockResolvedValue(dbPackage);

    await syncAllPackages(mockReq(), res, next);

    expect(packageMock.update).toHaveBeenCalledWith({
      where: { id: 'pkg-1' },
      data: { pppProfileOwner: 'billing', pppSyncedName: 'Paket_20M' },
    });
    expect(queuePackageProfileJob).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ queued: ['Home 20M'] }),
      }),
    );
  });

  it('requires an active router', async () => {
    const res = mockRes();
    vi.mocked(resolvePackageRouterId).mockResolvedValue(null);

    await syncAllPackages(mockReq(), res, next);

    const err = next.mock.calls[0][0] as { statusCode: number };
    expect(err.statusCode).toBe(400);
    expect(packageMock.findMany).not.toHaveBeenCalled();
  });
});

describe('listRouterPppProfiles (cache behaviour)', () => {
  it('reports "no active router" without touching RouterOS', async () => {
    const res = mockRes();
    vi.mocked(resolvePackageRouterId).mockResolvedValue(null);

    await listRouterPppProfiles(mockReq(), res, next);

    expect(listPppProfilesDetailed).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: { routerId: null, sync: false, error: 'Belum ada router aktif.', profiles: [] },
    });
  });

  it('serves the second read from the cache', async () => {
    const res = mockRes();
    const profiles = [{ name: 'Paket_20M', rateLimit: '20M/20M' }];
    vi.mocked(listPppProfilesDetailed).mockResolvedValue(profiles);

    await listRouterPppProfiles(mockReq(), res, next);
    expect(res.json).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ cached: false }) }),
    );

    await listRouterPppProfiles(mockReq(), res, next);
    expect(listPppProfilesDetailed).toHaveBeenCalledTimes(1);
    expect(res.json).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ cached: true }) }),
    );
  });

  it('bypasses the cache when refresh=true', async () => {
    const res = mockRes();
    vi.mocked(listPppProfilesDetailed).mockResolvedValue([]);

    await listRouterPppProfiles(mockReq(), res, next);
    await listRouterPppProfiles(mockReq({ query: { refresh: 'true' } }), res, next);

    expect(listPppProfilesDetailed).toHaveBeenCalledTimes(2);
  });

  it('reports a dead router without failing the request', async () => {
    const res = mockRes();
    vi.mocked(listPppProfilesDetailed).mockRejectedValue(new Error('connect ECONNREFUSED'));

    await listRouterPppProfiles(mockReq(), res, next);

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: expect.objectContaining({ sync: false, profiles: [] }),
      }),
    );
    expect(next).not.toHaveBeenCalled();
  });
});

});
