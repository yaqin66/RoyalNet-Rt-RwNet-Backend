import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import { prisma } from '../config/prisma';
import { createOrGetPortalSnapToken } from '../services/payment.service';
import { MONTH_NAMES_ID } from '../utils/invoiceNumber';

/** GET /api/portal/invoices — billing history for the logged in customer */
export const myInvoices = asyncHandler(async (req: Request, res: Response) => {
  const customerId = req.customer!.id;

  const invoices = await prisma.transaction.findMany({
    where: { customerId },
    orderBy: [{ periodYear: 'desc' }, { periodMonth: 'desc' }],
  });

  const data = invoices.map((inv) => ({
    id: inv.id,
    invoiceNumber: inv.invoiceNumber,
    periodMonth: inv.periodMonth,
    periodYear: inv.periodYear,
    periodLabel: `${MONTH_NAMES_ID[inv.periodMonth - 1] ?? inv.periodMonth} ${inv.periodYear}`,
    amount: Number(inv.amount),
    paymentStatus: inv.paymentStatus,
    invoiceStatus: inv.invoiceStatus,
    paymentMethod: inv.paymentMethod,
    paidAt: inv.paidAt,
    createdAt: inv.createdAt,
  }));

  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { dueDate: true },
  });

  res.json({
    success: true,
    data: data.map((inv) => ({ ...inv, dueDate: customer?.dueDate ?? null })),
  });
});

/** GET /api/portal/summary — dashboard summary for the portal home */
export const mySummary = asyncHandler(async (req: Request, res: Response) => {
  const customerId = req.customer!.id;

  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    include: { package: { select: { name: true, price: true, speedLimit: true } } },
  });

  const unpaid = await prisma.transaction.findFirst({
    where: { customerId, paymentStatus: { in: ['PENDING', 'FAILED', 'EXPIRED'] } },
    orderBy: [{ periodYear: 'asc' }, { periodMonth: 'asc' }],
  });

  const totalPaid = await prisma.transaction.aggregate({
    where: { customerId, paymentStatus: 'SUCCESS' },
    _sum: { amount: true },
    _count: true,
  });

  res.json({
    success: true,
    data: {
      customer: customer
        ? {
            name: customer.name,
            pppoeUsername: customer.pppoeUsername,
            status: customer.status,
            dueDate: customer.dueDate,
            address: customer.address,
            odpName: customer.odpName,
            odpPort: customer.odpPort,
            opticalPower: customer.opticalPower,
            package: {
              name: customer.package.name,
              price: Number(customer.package.price),
              speedLimit: customer.package.speedLimit,
            },
          }
        : null,
      unpaidInvoice: unpaid
        ? {
            id: unpaid.id,
            invoiceNumber: unpaid.invoiceNumber,
            periodLabel: `${MONTH_NAMES_ID[unpaid.periodMonth - 1] ?? unpaid.periodMonth} ${unpaid.periodYear}`,
            amount: Number(unpaid.amount),
            paymentStatus: unpaid.paymentStatus,
          }
        : null,
      totalPaid: Number(totalPaid._sum.amount ?? 0),
      paidCount: totalPaid._count,
    },
  });
});

/**
 * POST /api/portal/pay — create/reuse a Snap token for the current invoice.
 */
export const createPayment = asyncHandler(async (req: Request, res: Response) => {
  const result = await createOrGetPortalSnapToken(req.customer!.id);
  res.json({ success: true, data: result });
});
