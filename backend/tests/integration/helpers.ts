import type { Express } from 'express';
import type { Redis } from 'ioredis';
import { vi } from 'vitest';

/**
 * Shared harness for HTTP-level integration tests.
 *
 * The app talks to two external systems: Postgres (Prisma) and Redis (BullMQ).
 * Neither is available in CI or on a laptop running `npm test`, so both are
 * replaced with in-memory fakes via `vi.mock`. That keeps the suite hermetic and
 * fast while still exercising the real Express stack — middleware order, rate
 * limiters, validators, auth guards and error handling are all genuine.
 *
 * The `vi.mock` calls below are hoisted by Vitest above the imports in the test
 * file, so `src/app` and everything it pulls in resolve to the fakes.
 */

/** Records every Prisma call so tests can assert on queries without a database. */
export interface PrismaMock {
  [key: string]: unknown;
}

export const prismaMock = {
  $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
  adminUser: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    delete: vi.fn(),
  },
  customer: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    delete: vi.fn(),
  },
  package: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  transaction: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  mikrotikRouter: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
  },
  activityLog: {
    create: vi.fn().mockResolvedValue({ id: 'log-1' }),
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
  },
  mikrotikJob: {
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
    create: vi.fn(),
    update: vi.fn(),
  },
  $transaction: vi.fn(async (arg: unknown) =>
    typeof arg === 'function'
      ? (arg as (tx: unknown) => Promise<unknown>)(prismaMock)
      : Promise.all(arg as Promise<unknown>[]),
  ),
  $disconnect: vi.fn().mockResolvedValue(undefined),
};

/** Minimal Redis stand-in — enough for `withCronLock` and the readiness probe. */
export const redisMock = {
  status: 'ready' as string,
  get: vi.fn().mockResolvedValue(null),
  set: vi.fn().mockResolvedValue('OK'),
  del: vi.fn().mockResolvedValue(1),
  eval: vi.fn().mockResolvedValue(1),
  quit: vi.fn().mockResolvedValue('OK'),
  disconnect: vi.fn(),
  on: vi.fn(),
  once: vi.fn(),
  duplicate: vi.fn(),
} as unknown as Redis;

/** Register the module mocks. Call this at the top level of each test file. */
export function mockExternalServices(): void {
  vi.mock('../../src/config/prisma', () => ({ prisma: prismaMock }));
  vi.mock('../../src/config/redis', () => ({
    redis: redisMock,
    createRedisConnection: () => redisMock,
  }));
  // BullMQ must never touch real Redis; every queue operation becomes a no-op
  // that tests can spy on.
  vi.mock('../../src/jobs/queues/mikrotik.queue', () => ({
    enqueueMikrotikJob: vi.fn().mockResolvedValue({ id: 'job-1' }),
    queuePackageProfileJob: vi.fn().mockResolvedValue({ id: 'job-2' }),
    closeMikrotikQueue: vi.fn().mockResolvedValue(undefined),
  }));
}

/** Reset every `vi.fn()` on the Prisma and Redis fakes between tests. */
export function resetMocks(): void {
  const walk = (obj: Record<string, unknown>): void => {
    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object' && 'mockReset' in value) {
        (value as { mockReset: () => void }).mockReset();
      } else if (value && typeof value === 'object') {
        walk(value as Record<string, unknown>);
      }
    }
  };
  walk(prismaMock as unknown as Record<string, unknown>);
}

/** Boot the real Express app with mocked dependencies. */
export async function buildTestApp(): Promise<Express> {
  const { createApp } = await import('../../src/app');
  return createApp();
}
