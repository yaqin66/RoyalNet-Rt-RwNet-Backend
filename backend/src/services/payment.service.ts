import { snap } from '../config/midtrans';
import { prisma } from '../config/prisma';
import { BadRequest, NotFound } from '../utils/errors';
import { nextInvoiceNumber, currentPeriod, periodLabel } from '../utils/invoiceNumber';

/**
 * Create (or reuse) a Midtrans Snap token for a transaction.
 *
 * Required Midtrans params:
 *   - transaction_details.order_id    -> invoice number
 *   - transaction_details.gross_amount -> package price
 *   - customer_details                 -> name + phone
 */
export async function createSnapToken(transactionId: string): Promise<{
  snapToken: string;
  redirectUrl?: string;
  invoiceNumber: string;
  amount: number;
}> {
  const tx = await prisma.transaction.findUnique({
    where: { id: transactionId },
    include: { customer: { select: { name: true, phoneNumber: true, pppoeUsername: true } } },
  });
  if (!tx) throw NotFound('Transaksi tidak ditemukan');

  if (tx.paymentStatus === 'SUCCESS') {
    throw BadRequest('Tagihan ini sudah lunas');
  }

  // Reuse an existing, still-valid snap token when present.
  if (tx.midtransSnapToken && tx.paymentStatus === 'PENDING') {
    return {
      snapToken: tx.midtransSnapToken,
      invoiceNumber: tx.invoiceNumber,
      amount: Number(tx.amount),
    };
  }

  const parameter = {
    transaction_details: {
      order_id: tx.invoiceNumber,
      gross_amount: Math.round(Number(tx.amount)),
    },
    customer_details: {
      first_name: tx.customer.name,
      phone: tx.customer.phoneNumber,
    },
    item_details: [
      {
        id: tx.invoiceNumber,
        price: Math.round(Number(tx.amount)),
        quantity: 1,
        name: `Internet ${periodLabel(tx.periodMonth, tx.periodYear)}`,
      },
    ],
  };

  const transaction = await snap.createTransaction(parameter);

  await prisma.transaction.update({
    where: { id: tx.id },
    data: {
      midtransSnapToken: transaction.token,
      midtransOrderId: tx.invoiceNumber,
      paymentStatus: 'PENDING',
    },
  });

  return {
    snapToken: transaction.token,
    redirectUrl: transaction.redirect_url,
    invoiceNumber: tx.invoiceNumber,
    amount: Number(tx.amount),
  };
}

/**
 * Create the current-period invoice for a customer if it does not exist yet,
 * then return its snap token. Used by the client portal "Bayar" button so a
 * customer can always pay the running month.
 */
export async function createOrGetPortalSnapToken(customerId: string): Promise<{
  snapToken: string;
  redirectUrl?: string;
  invoiceNumber: string;
  amount: number;
}> {
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    include: { package: true },
  });
  if (!customer) throw NotFound('Pelanggan tidak ditemukan');

  const { month, year } = currentPeriod();

  let tx = await prisma.transaction.findFirst({
    where: { customerId, periodMonth: month, periodYear: year },
  });

  if (!tx) {
    const invoiceNumber = await nextInvoiceNumber(year, month);
    tx = await prisma.transaction.create({
      data: {
        customerId,
        invoiceNumber,
        periodMonth: month,
        periodYear: year,
        amount: customer.package.price,
      },
    });
  }

  return createSnapToken(tx.id);
}
