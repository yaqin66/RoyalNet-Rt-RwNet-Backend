import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Unit tests for the shared MikroTik job executor.
 *
 * `executeMikrotikJob` is the single source of truth for router work: the BullMQ
 * worker and the Redis-less inline fallback both call it. Every guard in here is
 * therefore a production-safety guard — if one regresses, both execution paths
 * regress together. The tests stub `mikrotik.service` so nothing touches a real
 * router.
 */

vi.mock('../config/prisma', async () => {
  const { prismaMock } = await import('../../tests/integration/helpers');
  return { prisma: prismaMock };
});

vi.mock('../services/mikrotik.service', () => ({
  createPppoeSecret: vi.fn(),
  setProfileAndDisconnect: vi.fn(),
  updatePppoeProfile: vi.fn(),
  disconnectActiveSession: vi.fn(),
  listPppProfiles: vi.fn(),
  upsertPppProfile: vi.fn(),
  removePppProfile: vi.fn(),
}));

const {
  executeMikrotikJob,
  markJobProcessing,
  markJobDone,
  markJobFailed,
} = await import('./mikrotikJobRunner');
const svc = await import('../services/mikrotik.service');
const { prismaMock } = await import('../../tests/integration/helpers');

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(svc.listPppProfiles).mockResolvedValue(['paket-10mbps', 'paket-20mbps']);
  vi.mocked(svc.createPppoeSecret).mockResolvedValue(undefined);
  vi.mocked(svc.updatePppoeProfile).mockResolvedValue(undefined);
  vi.mocked(svc.disconnectActiveSession).mockResolvedValue(undefined);
  vi.mocked(svc.setProfileAndDisconnect).mockResolvedValue(undefined);
  vi.mocked(svc.upsertPppProfile).mockResolvedValue(undefined);
  vi.mocked(svc.removePppProfile).mockResolvedValue(undefined);
  prismaMock.package.findFirst.mockResolvedValue(null);
});

describe('executeMikrotikJob - CREATE_SECRET', () => {
  it('creates the secret when the profile exists on the router', async () => {
    await executeMikrotikJob({
      jobType: 'CREATE_SECRET',
      routerId: 'router-1',
      username: 'budi',
      password: 'rahasia',
      profile: 'paket-10mbps',
      customerId: 'cust-1',
    });

    expect(svc.listPppProfiles).toHaveBeenCalledWith('router-1');
    expect(svc.createPppoeSecret).toHaveBeenCalledWith('router-1', {
      username: 'budi',
      password: 'rahasia',
      profile: 'paket-10mbps',
      comment: 'Customer cust-1',
    });
  });

  it('omits the comment when there is no customer id', async () => {
    await executeMikrotikJob({
      jobType: 'CREATE_SECRET',
      routerId: 'router-1',
      username: 'budi',
      password: 'rahasia',
      profile: 'paket-10mbps',
    });

    expect(svc.createPppoeSecret).toHaveBeenCalledWith(
      'router-1',
      expect.objectContaining({ comment: undefined }),
    );
  });

  it('rejects a missing password before touching the router', async () => {
    await expect(
      executeMikrotikJob({
        jobType: 'CREATE_SECRET',
        routerId: 'router-1',
        username: 'budi',
        profile: 'paket-10mbps',
      }),
    ).rejects.toThrow('CREATE_SECRET membutuhkan password dan profile');

    expect(svc.createPppoeSecret).not.toHaveBeenCalled();
  });

  it('rejects a missing profile before touching the router', async () => {
    await expect(
      executeMikrotikJob({
        jobType: 'CREATE_SECRET',
        routerId: 'router-1',
        username: 'budi',
        password: 'rahasia',
      }),
    ).rejects.toThrow('CREATE_SECRET membutuhkan password dan profile');

    expect(svc.createPppoeSecret).not.toHaveBeenCalled();
  });

  /**
   * The #1 reported field bug is "pelanggan ada di web tapi tidak muncul di PPP
   * secrets": RouterOS silently rejects an unknown profile. The guard turns that
   * into an actionable message listing what the router actually has.
   */
  it('fails with the list of available profiles when the profile is unknown', async () => {
    vi.mocked(svc.listPppProfiles).mockResolvedValue(['paket-10mbps']);

    const err = await executeMikrotikJob({
      jobType: 'CREATE_SECRET',
      routerId: 'router-1',
      username: 'budi',
      password: 'rahasia',
      profile: 'paket-99mbps',
    }).catch((e: unknown) => e as Error);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('tidak ada di router');
    expect((err as Error).message).toContain('paket-10mbps');
    expect(svc.createPppoeSecret).not.toHaveBeenCalled();
  });
});

describe('executeMikrotikJob - UPDATE_PROFILE', () => {
  it('updates the PPPoE profile', async () => {
    await executeMikrotikJob({
      jobType: 'UPDATE_PROFILE',
      routerId: 'router-1',
      username: 'budi',
      profile: 'paket-20mbps',
    });

    expect(svc.updatePppoeProfile).toHaveBeenCalledWith('router-1', 'budi', 'paket-20mbps');
  });

  it('rejects a missing profile', async () => {
    await expect(
      executeMikrotikJob({ jobType: 'UPDATE_PROFILE', routerId: 'router-1', username: 'budi' }),
    ).rejects.toThrow('UPDATE_PROFILE membutuhkan profile');

    expect(svc.updatePppoeProfile).not.toHaveBeenCalled();
  });
});

describe('executeMikrotikJob - DISCONNECT_SESSION', () => {
  it('disconnects the active session for the username', async () => {
    await executeMikrotikJob({
      jobType: 'DISCONNECT_SESSION',
      routerId: 'router-1',
      username: 'budi',
    });

    expect(svc.disconnectActiveSession).toHaveBeenCalledWith('router-1', 'budi');
  });

  it('needs neither a password nor a profile', async () => {
    // Isolation only needs to kick the session off the router.
    await expect(
      executeMikrotikJob({ jobType: 'DISCONNECT_SESSION', routerId: 'router-1', username: 'budi' }),
    ).resolves.toBeUndefined();
  });
});

describe('executeMikrotikJob - SET_PROFILE_AND_DISCONNECT', () => {
  it('sets the profile and disconnects in one router round-trip', async () => {
    await executeMikrotikJob({
      jobType: 'SET_PROFILE_AND_DISCONNECT',
      routerId: 'router-1',
      username: 'budi',
      profile: 'isolir',
    });

    expect(svc.setProfileAndDisconnect).toHaveBeenCalledWith('router-1', 'budi', 'isolir');
  });

  it('rejects a missing profile', async () => {
    await expect(
      executeMikrotikJob({
        jobType: 'SET_PROFILE_AND_DISCONNECT',
        routerId: 'router-1',
        username: 'budi',
      }),
    ).rejects.toThrow('SET_PROFILE_AND_DISCONNECT membutuhkan profile');
  });
});

describe('executeMikrotikJob - SYNC_PROFILE', () => {
  it('upserts the profile with rate-limit and local address', async () => {
    await executeMikrotikJob({
      jobType: 'SYNC_PROFILE',
      routerId: 'router-1',
      username: 'budi',
      profile: 'paket-10mbps',
      rateLimit: '10M/10M',
      localAddress: '192.168.10.1',
    });

    expect(svc.upsertPppProfile).toHaveBeenCalledWith('router-1', {
      name: 'paket-10mbps',
      rateLimit: '10M/10M',
      localAddress: '192.168.10.1',
      comment: undefined,
    });
  });

  it('defaults localAddress to null so a cleared value propagates to the router', async () => {
    await executeMikrotikJob({
      jobType: 'SYNC_PROFILE',
      routerId: 'router-1',
      username: 'budi',
      profile: 'paket-10mbps',
      rateLimit: '10M/10M',
    });

    expect(svc.upsertPppProfile).toHaveBeenCalledWith(
      'router-1',
      expect.objectContaining({ localAddress: null }),
    );
  });

  it('derives a management comment from the customer id when none is given', async () => {
    await executeMikrotikJob({
      jobType: 'SYNC_PROFILE',
      routerId: 'router-1',
      username: 'budi',
      profile: 'paket-10mbps',
      rateLimit: '10M/10M',
      customerId: 'cust-1',
    });

    expect(svc.upsertPppProfile).toHaveBeenCalledWith(
      'router-1',
      expect.objectContaining({ comment: 'Paket cust-1 — dikelola ISP Billing' }),
    );
  });

  it('prefers an explicit comment over the derived one', async () => {
    await executeMikrotikJob({
      jobType: 'SYNC_PROFILE',
      routerId: 'router-1',
      username: 'budi',
      profile: 'paket-10mbps',
      rateLimit: '10M/10M',
      customerId: 'cust-1',
      comment: 'Paket 10 Mbps',
    });

    expect(svc.upsertPppProfile).toHaveBeenCalledWith(
      'router-1',
      expect.objectContaining({ comment: 'Paket 10 Mbps' }),
    );
  });

  it('rejects a missing profile', async () => {
    await expect(
      executeMikrotikJob({
        jobType: 'SYNC_PROFILE',
        routerId: 'router-1',
        username: 'budi',
        rateLimit: '10M/10M',
      }),
    ).rejects.toThrow('SYNC_PROFILE membutuhkan nama profile');
  });

  it('rejects a missing rate-limit', async () => {
    await expect(
      executeMikrotikJob({
        jobType: 'SYNC_PROFILE',
        routerId: 'router-1',
        username: 'budi',
        profile: 'paket-10mbps',
      }),
    ).rejects.toThrow('SYNC_PROFILE membutuhkan rate-limit');
  });
});

describe('executeMikrotikJob - DELETE_PROFILE', () => {
  it('removes the profile when no active package uses it', async () => {
    await executeMikrotikJob({
      jobType: 'DELETE_PROFILE',
      routerId: 'router-1',
      username: 'budi',
      profile: 'paket-lama',
    });

    expect(prismaMock.package.findFirst).toHaveBeenCalledWith({
      where: { mikrotikProfileName: 'paket-lama', isActive: true },
      select: { name: true },
    });
    expect(svc.removePppProfile).toHaveBeenCalledWith('router-1', 'paket-lama');
  });

  /**
   * The payload is built from the DB, but the row may have changed since. If a
   * package started using the profile in the meantime, deleting it from the
   * router would break that package's customers.
   */
  it('refuses to delete a profile still referenced by an active package', async () => {
    prismaMock.package.findFirst.mockResolvedValue({ name: 'Paket 10 Mbps' });

    const err = await executeMikrotikJob({
      jobType: 'DELETE_PROFILE',
      routerId: 'router-1',
      username: 'budi',
      profile: 'paket-10mbps',
    }).catch((e: unknown) => e as Error);

    expect((err as Error).message).toContain('masih dipakai paket aktif');
    expect((err as Error).message).toContain('Paket 10 Mbps');
    expect(svc.removePppProfile).not.toHaveBeenCalled();
  });

  it('rejects a missing profile name', async () => {
    await expect(
      executeMikrotikJob({ jobType: 'DELETE_PROFILE', routerId: 'router-1', username: 'budi' }),
    ).rejects.toThrow('DELETE_PROFILE membutuhkan nama profile');
  });
});

describe('executeMikrotikJob - unknown job type', () => {
  it('rejects a job type it does not implement', async () => {
    // A job queued by a newer deploy and picked up by an older worker must fail
    // loudly rather than be silently dropped.
    await expect(
      executeMikrotikJob({
        jobType: 'REBOOT_ROUTER',
        routerId: 'router-1',
        username: 'budi',
      } as unknown as Parameters<typeof executeMikrotikJob>[0]),
    ).rejects.toThrow('Job type tidak dikenal: REBOOT_ROUTER');
  });
});

describe('audit mirror helpers', () => {
  it('markJobProcessing flips the row to PROCESSING and bumps attempts', async () => {
    prismaMock.mikrotikJob.update.mockResolvedValue({});

    await markJobProcessing('job-1');

    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { status: 'PROCESSING', attempts: { increment: 1 } },
    });
  });

  it('markJobDone flips the row to DONE and clears the last error', async () => {
    prismaMock.mikrotikJob.update.mockResolvedValue({});

    await markJobDone('job-1');

    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { status: 'DONE', processedAt: expect.any(Date), lastError: null },
    });
  });

  it('markJobFailed records the reason', async () => {
    prismaMock.mikrotikJob.update.mockResolvedValue({});

    await markJobFailed('job-1', 'router offline');

    expect(prismaMock.mikrotikJob.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: { status: 'FAILED', lastError: 'router offline' },
    });
  });

  /**
   * The audit mirror is best-effort: the router work already happened, so a
   * failing bookkeeping write must never fail the job itself.
   */
  it('never rejects when the mirror write fails', async () => {
    prismaMock.mikrotikJob.update.mockRejectedValue(new Error('db down'));

    await expect(markJobProcessing('job-1')).resolves.toBeUndefined();
    await expect(markJobDone('job-1')).resolves.toBeUndefined();
    await expect(markJobFailed('job-1', 'boom')).resolves.toBeUndefined();
  });
});
