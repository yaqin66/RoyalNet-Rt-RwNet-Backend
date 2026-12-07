import type { NextFunction, Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Unit tests for the auth guards.
 *
 * These exercise the middleware in isolation -- no Express app, no HTTP layer --
 * so every branch in `requireAdmin` / `requireClient` can be asserted directly.
 * The integration suite in `tests/integration/app.test.ts` proves the wiring;
 * this file proves the decision table, including branches that only trigger for
 * unusual token shapes (wrong audience, stale role, header without the
 * `Bearer ` prefix) and would otherwise need a contrived HTTP request each.
 */

vi.mock('../config/prisma', async () => {
  const { prismaMock } = await import('../../tests/integration/helpers');
  return { prisma: prismaMock };
});

const { requireAdmin, requireClient } = await import('./auth');
const { signAdminToken, signClientToken } = await import('../utils/jwt');
const { prismaMock } = await import('../../tests/integration/helpers');

/** Minimal Express request stand-in -- only the fields the guards read. */
function makeReq(headers: Record<string, string> = {}): Request {
  return { headers } as unknown as Request;
}

/** Capture `next(err)` without booting Express. */
function makeNext(): NextFunction {
  return vi.fn();
}

const activeAdmin = {
  id: 'admin-1',
  email: 'admin@isp.test',
  name: 'Admin Satu',
  role: 'SUPER_ADMIN' as const,
  isActive: true,
};

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

/** Extract the error passed to `next`, or null when the guard passed through. */
function errorFrom(next: NextFunction): ({ statusCode?: number; message?: string } & Error) | null {
  const calls = (next as unknown as { mock: { calls: unknown[][] } }).mock.calls;
  const [first] = calls[0] ?? [];
  if (first === undefined) return null;
  return first as { statusCode?: number; message?: string } & Error;
}

/** A valid admin token signed exactly the way `auth.controller` does. */
function adminToken(role: 'SUPER_ADMIN' | 'TEKNISI' = 'SUPER_ADMIN', sub = 'admin-1'): string {
  return signAdminToken({ sub, email: 'admin@isp.test', name: 'Admin Satu', role });
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.adminUser.findUnique.mockResolvedValue(activeAdmin);
});

describe('requireAdmin - token extraction', () => {
  it('rejects a request with no Authorization header', async () => {
    const next = makeNext();
    await requireAdmin()(makeReq(), {} as Response, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(errorFrom(next)?.statusCode).toBe(401);
    expect(errorFrom(next)?.message).toContain('Token tidak ditemukan');
    expect(prismaMock.adminUser.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a header that is not a Bearer scheme', async () => {
    const next = makeNext();
    await requireAdmin()(makeReq({ authorization: 'Basic abc123' }), {} as Response, next);

    expect(errorFrom(next)?.statusCode).toBe(401);
    expect(prismaMock.adminUser.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a Bearer header carrying an empty token', async () => {
    const next = makeNext();
    await requireAdmin()(makeReq({ authorization: 'Bearer    ' }), {} as Response, next);

    expect(errorFrom(next)?.statusCode).toBe(401);
  });

  it('rejects a malformed JWT', async () => {
    const next = makeNext();
    await requireAdmin()(makeReq(bearer('not-a-jwt')), {} as Response, next);

    expect(errorFrom(next)?.statusCode).toBe(401);
    expect(errorFrom(next)?.message).toContain('kadaluarsa');
  });
});

describe('requireAdmin - audience checks', () => {
  it('rejects a client token presented to the admin guard', async () => {
    const clientToken = signClientToken({ sub: 'cust-1', pppoeUsername: 'budi' });
    const next = makeNext();

    await requireAdmin()(makeReq(bearer(clientToken)), {} as Response, next);

    expect(errorFrom(next)?.statusCode).toBe(401);
    expect(errorFrom(next)?.message).toContain('dashboard admin');
    // The audience check runs before the DB re-check.
    expect(prismaMock.adminUser.findUnique).not.toHaveBeenCalled();
  });
});

describe('requireAdmin - account state re-check', () => {
  it('rejects a valid token whose admin row was deleted', async () => {
    prismaMock.adminUser.findUnique.mockResolvedValue(null);
    const next = makeNext();

    await requireAdmin()(makeReq(bearer(adminToken())), {} as Response, next);

    expect(errorFrom(next)?.statusCode).toBe(401);
    expect(errorFrom(next)?.message).toContain('dinonaktifkan');
  });

  it('rejects a valid token whose admin row was deactivated', async () => {
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...activeAdmin, isActive: false });
    const next = makeNext();

    await requireAdmin()(makeReq(bearer(adminToken())), {} as Response, next);

    expect(errorFrom(next)?.statusCode).toBe(401);
  });

  it('looks the admin up by the token subject', async () => {
    const next = makeNext();

    await requireAdmin()(makeReq(bearer(adminToken('SUPER_ADMIN', 'admin-1'))), {} as Response, next);

    expect(prismaMock.adminUser.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'admin-1' } }),
    );
    expect(errorFrom(next)).toBeNull();
  });
});

describe('requireAdmin - role enforcement', () => {
  it('passes without a role check when no roles are requested', async () => {
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...activeAdmin, role: 'TEKNISI' });
    const next = makeNext();

    await requireAdmin()(makeReq(bearer(adminToken('TEKNISI'))), {} as Response, next);

    expect(errorFrom(next)).toBeNull();
  });

  it('rejects when the token role is not in the allowed list', async () => {
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...activeAdmin, role: 'TEKNISI' });
    const next = makeNext();

    await requireAdmin('SUPER_ADMIN')(makeReq(bearer(adminToken('TEKNISI'))), {} as Response, next);

    expect(errorFrom(next)?.statusCode).toBe(403);
  });

  /**
   * The DB is the source of truth: a token minted while the admin was SUPER_ADMIN
   * must stop working the moment the row is demoted, without waiting for the 12h
   * token expiry.
   */
  it('trusts the database role over the role baked into the token', async () => {
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...activeAdmin, role: 'TEKNISI' });
    const next = makeNext();

    await requireAdmin('SUPER_ADMIN')(makeReq(bearer(adminToken('SUPER_ADMIN'))), {} as Response, next);

    expect(errorFrom(next)?.statusCode).toBe(403);
  });

  it('overwrites req.admin with the fresh database identity', async () => {
    prismaMock.adminUser.findUnique.mockResolvedValue({
      ...activeAdmin,
      email: 'fresh@isp.test',
      name: 'Nama Baru',
      role: 'SUPER_ADMIN',
    });
    const req = makeReq(bearer(adminToken('TEKNISI')));
    const next = makeNext();

    await requireAdmin()(req, {} as Response, next);

    expect(errorFrom(next)).toBeNull();
    expect(req.admin).toMatchObject({
      sub: 'admin-1',
      email: 'fresh@isp.test',
      name: 'Nama Baru',
      role: 'SUPER_ADMIN',
      type: 'admin',
    });
  });
});

describe('requireAdmin - error propagation', () => {
  it('converts an unexpected verification failure into a 401', async () => {
    // A token signed with a different secret throws a plain Error without a
    // `statusCode`, which must surface as Unauthorized rather than a 500.
    const jwt = (await import('jsonwebtoken')).default;
    const forged = jwt.sign({ sub: 'admin-1', role: 'SUPER_ADMIN', type: 'admin' }, 'wrong-secret');
    const next = makeNext();

    await requireAdmin()(makeReq(bearer(forged)), {} as Response, next);

    expect(errorFrom(next)?.statusCode).toBe(401);
  });

  it('passes a domain error carrying a statusCode straight through', async () => {
    const { AppError } = await import('../utils/errors');
    prismaMock.adminUser.findUnique.mockResolvedValue({ ...activeAdmin, role: 'TEKNISI' });
    const next = makeNext();

    await requireAdmin('SUPER_ADMIN')(makeReq(bearer(adminToken('TEKNISI'))), {} as Response, next);

    // The guard's own Forbidden must not be re-wrapped as a 401.
    expect(errorFrom(next)).toBeInstanceOf(AppError);
    expect(errorFrom(next)?.statusCode).toBe(403);
  });
});

describe('requireClient', () => {
  it('rejects a request with no token', () => {
    const next = makeNext();
    requireClient(makeReq(), {} as Response, next);

    expect(errorFrom(next)?.statusCode).toBe(401);
  });

  it('rejects an admin token presented to the client guard', () => {
    const next = makeNext();

    requireClient(makeReq(bearer(adminToken())), {} as Response, next);

    expect(errorFrom(next)?.statusCode).toBe(401);
    expect(errorFrom(next)?.message).toContain('portal pelanggan');
  });

  it('populates req.customer from a valid client token', () => {
    const token = signClientToken({ sub: 'cust-1', pppoeUsername: 'budi' });
    const req = makeReq(bearer(token));
    const next = makeNext();

    requireClient(req, {} as Response, next);

    expect(errorFrom(next)).toBeNull();
    expect(req.customer).toEqual({ id: 'cust-1', pppoeUsername: 'budi' });
  });

  it('does not touch the database', () => {
    const token = signClientToken({ sub: 'cust-1', pppoeUsername: 'budi' });
    const next = makeNext();

    requireClient(makeReq(bearer(token)), {} as Response, next);

    expect(prismaMock.adminUser.findUnique).not.toHaveBeenCalled();
  });
});
