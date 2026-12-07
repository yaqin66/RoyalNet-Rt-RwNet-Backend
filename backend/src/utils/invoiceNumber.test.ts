import { describe, expect, it } from 'vitest';
import { MONTH_NAMES_ID, currentPeriod, generateInvoiceNumber, periodLabel } from './invoiceNumber';

/**
 * Invoice numbers are printed on customer bills and are the key Midtrans echoes
 * back in webhooks. The format `INV/YYYYMM/XXXX` is mandatory, and the sequence
 * must never repeat within a month.
 */
type Client = Parameters<typeof generateInvoiceNumber>[0];

/** Build a fake Prisma client returning a fixed "last row" for a prefix. */
function clientReturning(rows: Record<string, string | null>): Client {
  return {
    transaction: {
      findFirst: async ({ where }: { where: { invoiceNumber: { startsWith: string } } }) => {
        const value = rows[where.invoiceNumber.startsWith];
        return value === undefined || value === null ? null : { invoiceNumber: value };
      },
    },
  } as unknown as Client;
}

describe('generateInvoiceNumber', () => {
  it('starts a month at 0001', async () => {
    const client = clientReturning({});
    await expect(generateInvoiceNumber(client, 2026, 1)).resolves.toBe('INV/202601/0001');
  });

  it('pads the month to two digits', async () => {
    const client = clientReturning({});
    await expect(generateInvoiceNumber(client, 2026, 9)).resolves.toBe('INV/202609/0001');
    await expect(generateInvoiceNumber(client, 2026, 10)).resolves.toBe('INV/202610/0001');
  });

  it('increments from the highest existing sequence', async () => {
    const client = clientReturning({ 'INV/202601/': 'INV/202601/0042' });
    await expect(generateInvoiceNumber(client, 2026, 1)).resolves.toBe('INV/202601/0043');
  });

  it('pads the sequence to four digits', async () => {
    const client = clientReturning({ 'INV/202603/': 'INV/202603/0009' });
    await expect(generateInvoiceNumber(client, 2026, 3)).resolves.toBe('INV/202603/0010');
  });

  it('keeps growing past 9999 rather than wrapping (uniqueness beats width)', async () => {
    const client = clientReturning({ 'INV/202612/': 'INV/202612/9999' });
    await expect(generateInvoiceNumber(client, 2026, 12)).resolves.toBe('INV/202612/10000');
  });

  it('scopes the sequence per month — January does not affect February', async () => {
    const client = clientReturning({ 'INV/202601/': 'INV/202601/0050' });
    await expect(generateInvoiceNumber(client, 2026, 2)).resolves.toBe('INV/202602/0001');
  });

  it('recovers from an unparseable trailing segment by restarting at 0001', async () => {
    const client = clientReturning({ 'INV/202601/': 'INV/202601/ABC' });
    await expect(generateInvoiceNumber(client, 2026, 1)).resolves.toBe('INV/202601/0001');
  });
});

describe('periodLabel / currentPeriod', () => {
  it('formats the period in Indonesian', () => {
    expect(periodLabel(1, 2026)).toBe('Januari 2026');
    expect(periodLabel(8, 2026)).toBe('Agustus 2026');
    expect(periodLabel(12, 2025)).toBe('Desember 2025');
  });

  it('exposes all twelve Indonesian month names in order', () => {
    expect(MONTH_NAMES_ID).toHaveLength(12);
    expect(MONTH_NAMES_ID[0]).toBe('Januari');
    expect(MONTH_NAMES_ID[11]).toBe('Desember');
  });

  it('derives the current period from a date (1-based month)', () => {
    expect(currentPeriod(new Date('2026-10-22T10:00:00Z'))).toMatchObject({
      month: expect.any(Number),
      year: 2026,
    });
    expect(currentPeriod(new Date(2026, 0, 15))).toEqual({ month: 1, year: 2026 });
    expect(currentPeriod(new Date(2026, 11, 31))).toEqual({ month: 12, year: 2026 });
  });
});
