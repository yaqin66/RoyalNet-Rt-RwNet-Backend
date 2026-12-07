import { prisma } from '../config/prisma';
import { generateInvoiceNumber } from './invoiceNumber';

export interface GenerateMonthlyInvoicesParams {
  periodMonth: number;
  periodYear: number;
  /** Restrict generation to a specific set of customer ids. */
  customerIds?: string[];
  /** When true only customers with status ACTIVE receive an invoice. */
  onlyActive?: boolean;
}

export interface GenerateMonthlyInvoicesResult {
  created: string[]; // invoice numbers
  skipped: string[]; // pppoe usernames that already had an invoice
  periodMonth: number;
  periodYear: number;
  total: number;
}

/**
 * Shared monthly billing engine.
 *
 * Creates one invoice (Transaction) per customer for the given period.
 * Customers that already have an invoice for that period are skipped so the
 * routine is idempotent and safe to run from both the admin UI and the cron.
 *
 * The @@unique([customerId, periodMonth, periodYear]) constraint plus the
 * retry loop guard against invoice-number races.
 */
export async function generateMonthlyInvoices(
  params: GenerateMonthlyInvoicesParams,
): Promise<GenerateMonthlyInvoicesResult> {
  const { periodMonth, periodYear, customerIds, onlyActive = true } = params;

  const customers = await prisma.customer.findMany({
    where: {
      ...(onlyActive ? { status: 'ACTIVE' } : { status: { not: 'INACTIVE' } }),
      ...(customerIds && customerIds.length > 0 ? { id: { in: customerIds } } : {}),
    },
    include: { package: { select: { price: true } } },
  });

  const existing = await prisma.transaction.findMany({
    where: {
      periodMonth,
      periodYear,
      customerId: { in: customers.map((c) => c.id) },
    },
    select: { customerId: true },
  });
  const alreadyInvoiced = new Set(existing.map((e) => e.customerId));

  const created: string[] = [];
  const skipped: string[] = [];

  for (const customer of customers) {
    if (alreadyInvoiced.has(customer.id)) {
      skipped.push(customer.pppoeUsername);
      continue;
    }

    // Retry loop guards against invoice-number races.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const invoiceNumber = await generateInvoiceNumber(prisma, periodYear, periodMonth);
        await prisma.transaction.create({
          data: {
            customerId: customer.id,
            invoiceNumber,
            periodMonth,
            periodYear,
            amount: customer.package.price,
            paymentStatus: 'PENDING',
            invoiceStatus: 'UNPAID',
          },
        });
        created.push(invoiceNumber);
        break;
      } catch (err) {
        const isUnique =
          typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002';
        if (!isUnique || attempt === 4) throw err;
      }
    }
  }

  return {
    created,
    skipped,
    periodMonth,
    periodYear,
    total: customers.length,
  };
}
