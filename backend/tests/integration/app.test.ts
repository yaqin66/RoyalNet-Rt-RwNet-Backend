import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

// Registered before the app is imported, so `src/config/prisma` etc. are fakes.
vi.mock('../../src/config/prisma', async () => {
  const { prismaMock } = await import('./helpers');
  return { prisma: prismaMock };
});
vi.mock('../../src/config/redis', async () => {
  const { redisMock } = await import('./helpers');
  return { redis: redisMock, createRedisConnection: () => redisMock };
});
vi.mock('../../src/jobs/queues/mikrotik.queue', () => ({
  enqueueMikrotikJob: vi.fn().mockResolvedValue({ id: 'job-1' }),
  queuePackageProfileJob: vi.fn().mockResolvedValue({ id: 'job-2' }),
  closeMikrotikQueue: vi.fn().mockResolvedValue(undefined),
}));

const { buildTestApp, prismaMock } = await import('./helpers');
const { env } = await import('../../src/config/env');
const { resetRateLimitStore } = await import('../../src/middlewares/rateLimit');

const app = await buildTestApp();

/**
 * Build a valid admin JWT the same way `auth.controller` does.
 *
 * The subject MUST be signed as `sub` — that is what `AdminJwtPayload` declares
 * and what `requireAdmin` reads back out (`payload.sub`). Signing `{ id: ... }`
 * produces a token whose `sub` is `undefined`; the guard would then look up an
 * admin with a null id and only appear to work because tests stub
 * `adminUser.findUnique` unconditionally. Keep this in sync with
 * `src/utils/jwt.ts`.
 */
async function adminToken(role = 'SUPER_ADMIN', sub = 'admin-1'): Promise<string> {
  const jwt = (await import('jsonwebtoken')).default;
  return jwt.sign({ sub, email: 'admin@isp.test', role, type: 'admin' }, env.JWT_SECRET, {
    expiresIn: '1h',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // The limiter store is module-level state shared across tests; clear it so a
  // previous case cannot push a later one over its limit.
  resetRateLimitStore();
  // Default: an active SUPER_ADMIN row exists, so `requireAdmin` passes.
  prismaMock.adminUser.findUnique.mockResolvedValue({
    id: 'admin-1',
    email: 'admin@isp.test',
    role: 'SUPER_ADMIN',
    isActive: true,
  });
});

describe('GET /api/health', () => {
  it('reports ready when the database and Redis both answer', async () => {
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true });
    expect(res.body.checks).toMatchObject({
      database: { ok: true },
      redis: { ok: true },
    });
    expect(prismaMock.$queryRaw).toHaveBeenCalled();
  });

  it('returns 503 when the database is unreachable', async () => {
    prismaMock.$queryRaw.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const res = await request(app).get('/api/health');

    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.checks.database.ok).toBe(false);
    expect(res.body.checks.database.detail).toContain('ECONNREFUSED');
  });

  it('skips dependency checks with ?shallow=true', async () => {
    const res = await request(app).get('/api/health?shallow=true');

    expect(res.status).toBe(200);
    expect(res.body.checks).toEqual({ api: { ok: true } });
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
  });

  it('is reachable without authentication', async () => {
    const res = await request(app).get('/api/health?shallow=true');
    expect(res.status).not.toBe(401);
  });
});

describe('authentication guards', () => {
  it('rejects a protected route with no token', async () => {
    const res = await request(app).get('/api/customers');
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('rejects a malformed token', async () => {
    const res = await request(app).get('/api/customers').set('Authorization', 'Bearer not-a-jwt');
    expect(res.status).toBe(401);
  });

  it('rejects a token signed with the wrong secret', async () => {
    const jwt = (await import('jsonwebtoken')).default;
    const forged = jwt.sign({ sub: 'admin-1', role: 'SUPER_ADMIN', type: 'admin' }, 'wrong-secret-value', {
      expiresIn: '1h',
    });

    const res = await request(app).get('/api/customers').set('Authorization', `Bearer ${forged}`);

    expect(res.status).toBe(401);
  });

  /**
   * Regression guard for the token-shape bug: `requireAdmin` resolves the admin
   * row from `payload.sub`. A token carrying the subject under any other key must
   * not be able to impersonate `admin-1`, so the mock is keyed by the id it is
   * asked for rather than returning a fixed row for every query.
   */
  it('resolves the admin row from the token subject, not an arbitrary id', async () => {
    prismaMock.adminUser.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
      where.id === 'admin-1'
        ? { id: 'admin-1', email: 'admin@isp.test', role: 'SUPER_ADMIN', isActive: true }
        : null,
    );
    prismaMock.customer.count.mockResolvedValue(0);
    prismaMock.customer.findMany.mockResolvedValue([]);

    const valid = await adminToken('SUPER_ADMIN', 'admin-1');
    const unknown = await adminToken('SUPER_ADMIN', 'admin-999');

    const okRes = await request(app).get('/api/customers').set('Authorization', `Bearer ${valid}`);
    expect(okRes.status).toBeLessThan(500);
    expect(prismaMock.adminUser.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'admin-1' } }),
    );

    vi.clearAllMocks();
    prismaMock.adminUser.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === 'admin-1'
          ? { id: 'admin-1', email: 'admin@isp.test', role: 'SUPER_ADMIN', isActive: true }
          : null,
    );

    const badRes = await request(app).get('/api/customers').set('Authorization', `Bearer ${unknown}`);
    expect(badRes.status).toBe(401);
  });

  it('rejects a valid token whose admin row is deactivated (revocation)', async () => {
    const token = await adminToken();
    prismaMock.adminUser.findUnique.mockResolvedValue({
      id: 'admin-1',
      email: 'admin@isp.test',
      role: 'SUPER_ADMIN',
      isActive: false,
    });

    const res = await request(app).get('/api/customers').set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(401);
  });

  it('rejects a valid token whose admin row no longer exists', async () => {
    const token = await adminToken();
    prismaMock.adminUser.findUnique.mockResolvedValue(null);

    const res = await request(app).get('/api/customers').set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(401);
  });

  it('accepts a valid token for an active admin', async () => {
    const token = await adminToken();
    prismaMock.customer.count.mockResolvedValue(0);
    prismaMock.customer.findMany.mockResolvedValue([]);

    const res = await request(app).get('/api/customers').set('Authorization', `Bearer ${token}`);

    expect(res.status).not.toBe(401);
    expect(res.status).toBeLessThan(500);
  });
});

describe('POST /api/payment/callback (Midtrans webhook)', () => {
  const serverKey = env.MIDTRANS_SERVER_KEY;

  const sign = (orderId: string, statusCode: string, grossAmount: string) =>
    crypto
      .createHash('sha512')
      .update(`${orderId}${statusCode}${grossAmount}${serverKey}`)
      .digest('hex');

  it('rejects a request with an invalid signature before touching the database', async () => {
    const res = await request(app).post('/api/payment/callback').send({
      order_id: 'INV/202601/0001',
      status_code: '200',
      gross_amount: '250000.00',
      signature_key: 'deadbeef',
      transaction_status: 'settlement',
    });

    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
    // The guard must run first: no lookup on a forged webhook.
    expect(prismaMock.transaction.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a request with a missing signature', async () => {
    const res = await request(app).post('/api/payment/callback').send({
      order_id: 'INV/202601/0001',
      status_code: '200',
      gross_amount: '250000.00',
      transaction_status: 'settlement',
    });

    expect(res.status).toBe(403);
    expect(prismaMock.transaction.findUnique).not.toHaveBeenCalled();
  });

  it('acknowledges an unknown but correctly signed order without processing it', async () => {
    prismaMock.transaction.findUnique.mockResolvedValue(null);

    const orderId = 'INV/202601/9999';
    const gross = '250000.00';
    const res = await request(app)
      .post('/api/payment/callback')
      .send({
        order_id: orderId,
        status_code: '200',
        gross_amount: gross,
        signature_key: sign(orderId, '200', gross),
        transaction_status: 'settlement',
      });

    // 200 so Midtrans stops retrying, but nothing was mutated.
    expect(res.status).toBe(200);
    expect(prismaMock.transaction.update).not.toHaveBeenCalled();
  });
});

describe('rate limiting', () => {
  it('locks out the admin login after repeated failures', async () => {
    prismaMock.adminUser.findUnique.mockResolvedValue(null);

    let sawTooMany = false;
    for (let i = 0; i < 14; i += 1) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: 'nobody@isp.test', password: 'wrong-password' });
      if (res.status === 429) {
        sawTooMany = true;
        break;
      }
    }

    // The limiter is 10 per 15 minutes, so a 429 must appear well within 14 tries.
    expect(sawTooMany).toBe(true);
  });

  it('does not apply the admin login limit to the health check', async () => {
    for (let i = 0; i < 12; i += 1) {
      const res = await request(app).get('/api/health?shallow=true');
      expect(res.status).toBe(200);
    }
  });
});

describe('404 handling', () => {
  it('returns a JSON 404 for unknown routes', async () => {
    const res = await request(app).get('/api/definitely-not-a-route');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });
});
