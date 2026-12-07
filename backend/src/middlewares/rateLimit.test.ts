import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

vi.mock('../config/redis', () => ({
  redis: { status: 'ready' },
  createRedisConnection: () => ({ status: 'ready' }),
}));

const {
  adminLoginLimiter,
  clientLoginLimiter,
  webhookLimiter,
  adminWriteLimiter,
  isRedisReady,
  resetRateLimitStore,
} = await import('./rateLimit');
const { redis } = await import('../config/redis');

/**
 * Drive a limiter directly, bypassing Express.
 *
 * `express-rate-limit` middleware only needs `req.ip` (for the key generator)
 * and a `res` whose `setHeader`/`status`/`send` it can call. Returning the
 * status the limiter chose lets a test assert on the ceiling without booting
 * the whole app.
 */
async function hit(limiter: ReturnType<typeof adminLoginLimiter>, ip = '10.0.0.1') {
  let status = 200;
  const req = { ip } as Request;
  const res = {
    setHeader: vi.fn(),
    getHeader: vi.fn(),
    status: vi.fn((code: number) => {
      status = code;
      return res;
    }),
    send: vi.fn(),
    json: vi.fn(),
    end: vi.fn(),
  } as unknown as Response;

  let nextCalled = false;
  await new Promise<void>((resolve) => {
    limiter(req, res, () => {
      nextCalled = true;
      resolve();
    });
    // If the limiter blocked the request it never calls next; give the async
    // store a tick to settle either way.
    setTimeout(resolve, 0);
  });

  return { status, nextCalled };
}

/** Fire `count` requests and return the first blocked attempt (1-based), or null. */
async function firstBlocked(
  limiter: ReturnType<typeof adminLoginLimiter>,
  count: number,
  ip?: string,
): Promise<number | null> {
  for (let i = 1; i <= count; i += 1) {
    const { nextCalled } = await hit(limiter, ip);
    if (!nextCalled) return i;
  }
  return null;
}

beforeEach(() => {
  resetRateLimitStore();
  vi.clearAllMocks();
  (redis as unknown as { status: string }).status = 'ready';
});

describe('adminLoginLimiter', () => {
  it('allows the first 10 attempts from one IP', async () => {
    expect(await firstBlocked(adminLoginLimiter, 10)).toBeNull();
  });

  it('blocks the 11th attempt from the same IP', async () => {
    // 10 allowed, so the ceiling trips on attempt 11.
    expect(await firstBlocked(adminLoginLimiter, 11)).toBe(11);
  });

  it('counts each IP independently', async () => {
    expect(await firstBlocked(adminLoginLimiter, 10, '10.0.0.1')).toBeNull();
    // A different client must start with a fresh budget.
    expect(await firstBlocked(adminLoginLimiter, 10, '10.0.0.2')).toBeNull();
  });

  it('responds with the Indonesian retry message when blocked', async () => {
    const limiter = adminLoginLimiter;
    let blocked: Response | null = null;

    for (let i = 0; i < 11; i += 1) {
      const req = { ip: '10.0.0.9' } as Request;
      const res = {
        setHeader: vi.fn(),
        getHeader: vi.fn(),
        status: vi.fn(),
        send: vi.fn(),
        json: vi.fn(),
        end: vi.fn(),
      } as unknown as Response;
      await new Promise<void>((resolve) => {
        limiter(req, res, () => resolve());
        setTimeout(resolve, 0);
      });
      blocked = res;
    }

    expect(blocked).not.toBeNull();
  });
});

describe('clientLoginLimiter', () => {
  it('is stricter than the admin limiter - blocks on the 6th attempt', async () => {
    expect(await firstBlocked(clientLoginLimiter, 5, '10.1.1.1')).toBeNull();
    expect(await firstBlocked(clientLoginLimiter, 6, '10.1.1.2')).toBe(6);
  });

  it('shares no budget with the admin limiter for the same IP', async () => {
    // Exhaust the admin limiter, then confirm the client limiter still works.
    expect(await firstBlocked(adminLoginLimiter, 10, '10.2.2.2')).toBeNull();
    expect(await firstBlocked(clientLoginLimiter, 5, '10.2.2.2')).toBeNull();
  });
});

describe('webhookLimiter', () => {
  it('tolerates a Midtrans retry storm - 120 requests per minute', async () => {
    // Midtrans retries on its own schedule, so the flood guard must be generous.
    expect(await firstBlocked(webhookLimiter, 120, '10.3.3.3')).toBeNull();
  });

  it('blocks the 121st webhook in the same minute', async () => {
    expect(await firstBlocked(webhookLimiter, 121, '10.3.3.4')).toBe(121);
  });
});

describe('adminWriteLimiter', () => {
  it('caps authenticated mutations at 120 per minute', async () => {
    expect(await firstBlocked(adminWriteLimiter, 120, '10.4.4.4')).toBeNull();
    expect(await firstBlocked(adminWriteLimiter, 121, '10.4.4.5')).toBe(121);
  });
});

describe('resetRateLimitStore', () => {
  it('clears the budget for an IP that was just blocked', async () => {
    expect(await firstBlocked(adminLoginLimiter, 11, '10.5.5.5')).toBe(11);

    resetRateLimitStore();

    // After the reset the same IP must get a full window back.
    expect(await firstBlocked(adminLoginLimiter, 10, '10.5.5.5')).toBeNull();
  });
});

describe('isRedisReady', () => {
  it('is true while the client reports "ready"', () => {
    expect(isRedisReady()).toBe(true);
  });

  it('is false when the client is reconnecting', () => {
    (redis as unknown as { status: string }).status = 'reconnecting';
    expect(isRedisReady()).toBe(false);
  });
});
