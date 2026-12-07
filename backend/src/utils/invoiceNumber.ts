import { prisma } from '../config/prisma';

/** Minimal client surface used here (works with both PrismaClient and a tx client). */
type InvoiceNumberClient = {
  transaction: {
    findFirst: (args: {
      where: { invoiceNumber: { startsWith: string } };
      orderBy: { invoiceNumber: 'desc' };
      select: { invoiceNumber: true };
    }) => Promise<{ invoiceNumber: string } | null>;
  };
};

/**
 * Generate an invoice number in the mandatory format: INV/YYYYMM/XXXX
 * XXXX is a per-month sequence padded to 4 digits (0001, 0002, ...).
 *
 * Race-safe: callers rely on the @@unique(invoiceNumber) constraint and retry.
 */
export async function generateInvoiceNumber(
  client: InvoiceNumberClient,
  periodYear: number,
  periodMonth: number,
): Promise<string> {
  const prefix = `INV/${periodYear}${String(periodMonth).padStart(2, '0')}/`;

  const last = await client.transaction.findFirst({
    where: { invoiceNumber: { startsWith: prefix } },
    orderBy: { invoiceNumber: 'desc' },
    select: { invoiceNumber: true },
  });

  let nextSeq = 1;
  if (last) {
    const seqPart = last.invoiceNumber.split('/').pop() ?? '';
    const parsed = Number.parseInt(seqPart, 10);
    if (!Number.isNaN(parsed)) nextSeq = parsed + 1;
  }

  return `${prefix}${String(nextSeq).padStart(4, '0')}`;
}

/** Convenience wrapper using the shared Prisma client. */
export const nextInvoiceNumber = (year: number, month: number): Promise<string> =>
  generateInvoiceNumber(prisma as unknown as InvoiceNumberClient, year, month);

/** Indonesian month names (1 = Januari). */
export const MONTH_NAMES_ID = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
] as const;

export function periodLabel(month: number, year: number): string {
  return `${MONTH_NAMES_ID[month - 1] ?? month} ${year}`;
}

export function currentPeriod(date = new Date()): { month: number; year: number } {
  return { month: date.getMonth() + 1, year: date.getFullYear() };
}
