import { beforeEach, describe, expect, it, vi } from 'vitest';

// The queue module builds a real BullMQ `Queue` (which connects to Redis) at
// import time. Stub both so importing is side-effect free.
vi.mock('bullmq', () => {
  class FakeQueue {
    add = vi.fn().mockResolvedValue({ id: 'job-1' });
  }
  return { Queue: FakeQueue };
});
vi.mock('../../config/redis', () => ({ redis: {} }));

import {
  buildMikrotikJobId,
  enqueueMikrotikJob,
  mikrotikQueue,
  type MikrotikJobData,
} from './mikrotik.queue';

const base: MikrotikJobData = {
  jobType: 'SET_PROFILE_AND_DISCONNECT',
  routerId: 'router-1',
  username: 'customer-001',
  profile: 'Profile_Isolir',
};

describe('buildMikrotikJobId', () => {
  it('is deterministic for the same intent', () => {
    expect(buildMikrotikJobId({ ...base })).toBe(buildMikrotikJobId({ ...base }));
  });

  it('matches the documented type:router:username:profile shape', () => {
    expect(buildMikrotikJobId(base)).toBe(
      'SET_PROFILE_AND_DISCONNECT:router-1:customer-001:Profile_Isolir',
    );
  });

  it('differs per job type so two different operations never collide', () => {
    const setProfile = buildMikrotikJobId(base);
    const syncProfile = buildMikrotikJobId({ ...base, jobType: 'SYNC_PROFILE' });
    const deleteProfile = buildMikrotikJobId({ ...base, jobType: 'DELETE_PROFILE' });
    expect(setProfile).not.toBe(syncProfile);
    expect(setProfile).not.toBe(deleteProfile);
    expect(syncProfile).not.toBe(deleteProfile);
  });

  it('differs per router for the same customer (multi-POP migrations)', () => {
    const a = buildMikrotikJobId({ ...base, routerId: 'router-1' });
    const b = buildMikrotikJobId({ ...base, routerId: 'router-2' });
    expect(a).not.toBe(b);
  });

  it('differs per target profile', () => {
    const a = buildMikrotikJobId({ ...base, profile: 'Profile_Isolir' });
    const b = buildMikrotikJobId({ ...base, profile: 'Paket-20M' });
    expect(a).not.toBe(b);
  });

  it('ignores jobRecordId so the per-enqueue audit row does not defeat de-dup', () => {
    const a = buildMikrotikJobId({ ...base, jobRecordId: 'row-1' });
    const b = buildMikrotikJobId({ ...base, jobRecordId: 'row-2' });
    expect(a).toBe(b);
  });

  it('omits the profile segment when there is none', () => {
    expect(buildMikrotikJobId({ ...base, profile: undefined })).toBe(
      'SET_PROFILE_AND_DISCONNECT:router-1:customer-001',
    );
  });

  it('includes a password digest for CREATE_SECRET so a password fix is not swallowed', () => {
    const a = buildMikrotikJobId({ ...base, jobType: 'CREATE_SECRET', password: 'old-pass' });
    const b = buildMikrotikJobId({ ...base, jobType: 'CREATE_SECRET', password: 'new-pass' });
    expect(a).not.toBe(b);
  });

  it('never puts the raw password in the job id', () => {
    const id = buildMikrotikJobId({
      ...base,
      jobType: 'CREATE_SECRET',
      password: 'SuperSecret123',
    });
    expect(id).not.toContain('SuperSecret123');
    expect(id).toMatch(/pw[0-9a-f]{12}$/);
  });

  it('strips characters that are unsafe in a Redis key', () => {
    const id = buildMikrotikJobId({ ...base, username: 'user/with:odd chars' });
    expect(id).toMatch(/^[A-Za-z0-9_.:-]+$/);
    expect(id).not.toContain('/');
    expect(id).not.toContain(' ');
  });

  it('does not add a password digest for job types that take no password', () => {
    // SYNC_PROFILE never carries a password; a stray `password` field in the
    // payload must not change the id, or de-dup would break between a manual
    // sync and the same sync triggered by a package edit.
    const withPassword = buildMikrotikJobId({
      ...base,
      jobType: 'SYNC_PROFILE',
      password: 'SuperSecret123',
    });
    const withoutPassword = buildMikrotikJobId({ ...base, jobType: 'SYNC_PROFILE' });
    expect(withPassword).toBe(withoutPassword);
    expect(withPassword).not.toContain('SuperSecret123');
  });
});

describe('enqueueMikrotikJob', () => {
  // The fake Queue instance is module-level, so its `add` mock accumulates calls
  // across tests. Clear it before each test, otherwise `mock.calls[0]` still
  // points at the previous test's enqueue and the assertions read stale args.
  beforeEach(() => {
    (mikrotikQueue.add as unknown as ReturnType<typeof vi.fn>).mockClear();
  });

  it('passes a deterministic jobId to BullMQ when the caller supplies none', async () => {
    const add = mikrotikQueue.add as unknown as ReturnType<typeof vi.fn>;

    await enqueueMikrotikJob(base);

    expect(add).toHaveBeenCalledTimes(1);
    const [, , opts] = add.mock.calls[0] as [string, MikrotikJobData, { jobId?: string }];
    expect(opts.jobId).toBe(buildMikrotikJobId(base));
  });

  it('lets the caller override the job id', async () => {
    const add = mikrotikQueue.add as unknown as ReturnType<typeof vi.fn>;

    await enqueueMikrotikJob(base, { jobId: 'manual-override' });

    expect(add).toHaveBeenCalledTimes(1);
    const [, , opts] = add.mock.calls[0] as [string, MikrotikJobData, { jobId?: string }];
    expect(opts.jobId).toBe('manual-override');
  });

  it('rejects when Redis does not answer within the enqueue timeout', async () => {
    vi.useFakeTimers();
    const add = mikrotikQueue.add as unknown as ReturnType<typeof vi.fn>;
    // Simulate a hung Redis: the add never settles.
    add.mockImplementationOnce(() => new Promise(() => undefined));

    const pending = enqueueMikrotikJob(base);
    const assertion = expect(pending).rejects.toThrow(/timeout enqueue job/);
    await vi.advanceTimersByTimeAsync(2001);
    await assertion;

    vi.useRealTimers();
  });
});
