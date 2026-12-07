import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Tests for the router credential loader and error translation.
 *
 * Both sit on the "cannot reach the router" path, which is where admins lose the
 * most time: `describeRouterError` is the only thing standing between a raw
 * `connect ECONNREFUSED 192.168.88.1:8728` and a message telling the operator
 * to enable `/ip service api`. Each branch is therefore pinned by message.
 */

const prismaMock = {
  mikrotikRouter: { findUnique: vi.fn() },
};

vi.mock('../config/prisma', () => ({ prisma: prismaMock }));
vi.mock('routeros-client', () => ({
  RouterOSClient: class {
    connect = vi.fn();
    close = vi.fn();
    on = vi.fn();
  },
}));
vi.mock('../utils/crypto', () => ({ decryptSecret: vi.fn((v: string) => `dec:${v}`) }));

const { getRouterCredentials, describeRouterError, pingRouter } = await import('./mikrotik.service');

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getRouterCredentials', () => {
  it('maps a router row onto connection credentials and decrypts the password', async () => {
    prismaMock.mikrotikRouter.findUnique.mockResolvedValue({
      id: 'router-1',
      name: 'RB750',
      ipAddress: '192.168.88.1',
      apiUsername: 'admin',
      apiPassword: 'encrypted-blob',
      apiPort: 8728,
    });

    await expect(getRouterCredentials('router-1')).resolves.toEqual({
      id: 'router-1',
      name: 'RB750',
      host: '192.168.88.1',
      username: 'admin',
      password: 'dec:encrypted-blob',
      port: 8728,
    });
  });

  it('throws a NotFound naming the missing id', async () => {
    prismaMock.mikrotikRouter.findUnique.mockResolvedValue(null);
    await expect(getRouterCredentials('ghost')).rejects.toThrow(
      'Router dengan id ghost tidak ditemukan',
    );
  });

  it('never returns the raw encrypted password', async () => {
    prismaMock.mikrotikRouter.findUnique.mockResolvedValue({
      id: 'r',
      name: 'n',
      ipAddress: 'h',
      apiUsername: 'u',
      apiPassword: 'cipher',
      apiPort: 8728,
    });
    const creds = await getRouterCredentials('r');
    expect(creds.password).not.toBe('cipher');
  });
});

describe('describeRouterError', () => {
  it('explains a wrong API password', () => {
    expect(describeRouterError(new Error('invalid user name or password'))).toContain(
      'Username/password API salah',
    );
  });

  it('explains a timeout', () => {
    expect(describeRouterError(new Error('connect ETIMEDOUT'))).toContain('Timeout');
    expect(describeRouterError(new Error('sockTmOut'))).toContain('Timeout');
  });

  it('explains a refused connection with the API port hint', () => {
    expect(describeRouterError(new Error('connect ECONNREFUSED 10.0.0.1:8728'))).toContain(
      '/ip service api',
    );
  });

  it('explains an unreachable or unresolvable host', () => {
    expect(describeRouterError(new Error('EHOSTUNREACH'))).toContain('Host tidak dapat dijangkau');
    expect(describeRouterError(new Error('ENETUNREACH'))).toContain('Host tidak dapat dijangkau');
    expect(describeRouterError(new Error('getaddrinfo ENOTFOUND router.local'))).toContain(
      'Host tidak dapat dijangkau',
    );
  });

  it('flags a routeros-client integration bug separately', () => {
    expect(describeRouterError(new Error('api.menu is not a function'))).toContain(
      'Kesalahan integrasi library routeros-client',
    );
  });

  it('passes an unrecognised message through unchanged', () => {
    expect(describeRouterError(new Error('failure: no such item'))).toBe('failure: no such item');
  });

  it('handles a thrown non-Error value', () => {
    expect(describeRouterError('boom')).toBe('boom');
  });

  it('is case-insensitive', () => {
    expect(describeRouterError(new Error('INVALID PASSWORD'))).toContain(
      'Username/password API salah',
    );
  });
});

describe('pingRouter', () => {
  it('reports offline with a translated reason instead of throwing', async () => {
    prismaMock.mikrotikRouter.findUnique.mockResolvedValue(null);
    await expect(pingRouter('ghost')).resolves.toEqual({
      online: false,
      error: 'Router dengan id ghost tidak ditemukan',
    });
  });

  it('never throws even when the router is unreachable', async () => {
    prismaMock.mikrotikRouter.findUnique.mockResolvedValue({
      id: 'r',
      name: 'n',
      ipAddress: 'h',
      apiUsername: 'u',
      apiPassword: 'p',
      apiPort: 8728,
    });
    const result = await pingRouter('r');
    expect(result.online).toBe(false);
    expect(result.error).toBeTruthy();
  });
});
