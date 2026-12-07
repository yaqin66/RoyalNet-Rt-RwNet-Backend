import { describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { withCronLock } from './cronLock';

/**
 * The cron lock is what makes it safe to scale the API to more than one PM2
 * instance. These tests use a fake Redis so they stay fast and deterministic.
 */
function createFakeRedis(overrides: Partial<Record<'set' | 'eval', unknown>> = {}) {
  const set = vi.fn();
  const evalFn = vi.fn().mockResolvedValue(1);
  const client = { set, eval: evalFn } as unknown as Redis;
  Object.assign(client as object, overrides);
  return { client, set, eval: evalFn };
}

describe('withCronLock', () => {
  it('runs the job and releases the lock when it wins the race', async () => {
    const { client, set, eval: evalFn } = createFakeRedis();
    set.mockResolvedValue('OK');

    const result = await withCronLock('isolir', 60_000, async () => 'ran', client);

    expect(result).toBe('ran');
    expect(set).toHaveBeenCalledWith('cron:lock:isolir', expect.any(String), 'PX', 60_000, 'NX');
    expect(evalFn).toHaveBeenCalledTimes(1);
    // The release script must be token-scoped, never a bare DEL.
    expect(evalFn.mock.calls[0]?.[0]).toContain('redis.call("get", KEYS[1]) == ARGV[1]');
    expect(evalFn.mock.calls[0]?.[2]).toBe('cron:lock:isolir');
  });

  it('skips the job (returns null) when another process holds the lock', async () => {
    const { client, set, eval: evalFn } = createFakeRedis();
    set.mockResolvedValue(null); // NX rejected

    const fn = vi.fn().mockResolvedValue('should-not-run');
    const result = await withCronLock('billing', 60_000, fn, client);

    expect(result).toBeNull();
    expect(fn).not.toHaveBeenCalled();
    expect(evalFn).not.toHaveBeenCalled();
  });

  it('runs the job without the lock when Redis is unreachable', async () => {
    const { client, set } = createFakeRedis();
    set.mockRejectedValue(new Error('ECONNREFUSED'));

    // The warning is emitted through the structured logger (silent under
    // NODE_ENV=test), so the contract under test is the behaviour: the job runs.
    const fn = vi.fn().mockResolvedValue('ran-unlocked');
    const result = await withCronLock('isolir', 60_000, fn, client);

    expect(result).toBe('ran-unlocked');
    expect(fn).toHaveBeenCalledTimes(1);
    // No lock was held, so nothing may be released.
    expect(client.eval).not.toHaveBeenCalled();
  });

  it('still releases the lock when the job throws', async () => {
    const { client, set, eval: evalFn } = createFakeRedis();
    set.mockResolvedValue('OK');

    await expect(
      withCronLock(
        'isolir',
        60_000,
        async () => {
          throw new Error('job failed');
        },
        client,
      ),
    ).rejects.toThrow('job failed');

    expect(evalFn).toHaveBeenCalledTimes(1);
  });

  it('does not mask the job error when the release call itself fails', async () => {
    const { client, set, eval: evalFn } = createFakeRedis();
    set.mockResolvedValue('OK');
    evalFn.mockRejectedValue(new Error('redis gone during release'));

    await expect(
      withCronLock(
        'isolir',
        60_000,
        async () => {
          throw new Error('real failure');
        },
        client,
      ),
    ).rejects.toThrow('real failure');
  });

  it('uses a unique token per call so two runs cannot release each other', async () => {
    const { client, set } = createFakeRedis();
    set.mockResolvedValue('OK');

    await withCronLock('isolir', 60_000, async () => 1, client);
    await withCronLock('isolir', 60_000, async () => 2, client);

    const first = set.mock.calls[0]?.[1];
    const second = set.mock.calls[1]?.[1];
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first).not.toBe(second);
  });
});
