import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockExternalServices } from '../../../tests/integration/helpers';

mockExternalServices();

vi.mock('../../utils/activityLog', () => ({ logActivity: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../utils/cronLock', () => ({
  withCronLock: vi.fn(<T>(_key: string, _ttl: number, fn: () => Promise<T>) => fn()),
}));
vi.mock('node-cron', () => {
  const schedule = vi.fn(() => ({ stop: vi.fn() }));
  return { default: { schedule, validate: vi.fn(() => true) }, validate: vi.fn(() => true) };
});
vi.mock('../../utils/billingGenerator', () => ({
  generateMonthlyInvoices: vi.fn(),
}));

const { runBillingJobUnlocked } = await import('./generateMonthlyInvoices');
const { generateMonthlyInvoices } = await import('../../utils/billingGenerator');

const generateMock = vi.mocked(generateMonthlyInvoices);

/**
 * `GenerateMonthlyInvoicesResult.created`/`skipped` are invoice numbers and
 * usernames respectively, plus the period and a total — NOT row objects.
 */
const result = (created: string[], skipped: string[]) => ({
  created,
  skipped,
  periodMonth: 4,
  periodYear: 2026,
  total: created.length + skipped.length,
});

describe('runBillingJobUnlocked', () => {
  const NOW = new Date('2026-04-01T00:05:00');

  beforeEach(() => {
    vi.clearAllMocks();
    generateMock.mockResolvedValue(result([], []));
  });

  it('derives the period from the supplied clock, not the system clock', async () => {
    await runBillingJobUnlocked(NOW);

    expect(generateMock).toHaveBeenCalledWith({
      periodMonth: 4,
      periodYear: 2026,
      onlyActive: true,
    });
  });

  it('reports the created/skipped counts from the generator', async () => {
    generateMock.mockResolvedValue(
      result(['INV/202604/0001', 'INV/202604/0002', 'INV/202604/0003'], ['user-4']),
    );

    const summary = await runBillingJobUnlocked(NOW);

    expect(summary).toEqual({ created: 3, skipped: 1, periodMonth: 4, periodYear: 2026 });
  });

  it('passes onlyActive so isolated/suspended customers are never billed', async () => {
    await runBillingJobUnlocked(NOW);

    expect(generateMock.mock.calls[0][0]).toMatchObject({ onlyActive: true });
  });

  it('writes an audit row describing the run', async () => {
    const { logActivity } = await import('../../utils/activityLog');
    generateMock.mockResolvedValue(result(['INV/202604/0001'], []));

    await runBillingJobUnlocked(NOW);

    expect(logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: 'system:cron',
        action: 'BILLING_RUN',
        entity: 'Transaction',
        detail: expect.objectContaining({ created: 1, periodMonth: 4, periodYear: 2026 }),
      }),
    );
  });

  it('propagates generator failure so the cron wrapper can log it', async () => {
    generateMock.mockRejectedValue(new Error('db down'));

    await expect(runBillingJobUnlocked(NOW)).rejects.toThrow('db down');
  });
});
