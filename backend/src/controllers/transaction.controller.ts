import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import { prisma } from '../config/prisma';
import { BadRequest, Conflict, NotFound } from '../utils/errors';
import { logActivity } from '../utils/activityLog';
import { generateMonthlyInvoices } from '../utils/billingGenerator';
import { enqueueMikrotikJob } from '../jobs/queues/mikrotik.queue';
import type { GenerateInvoicesInput } from '../validators';

const TX_INCLUDE = {
  customer: {
    select: {
      id: true,
      name: true,
      pppoeUsername: true,
      phoneNumber: true,
      status: true,
      package: { select: { id: true, name: true, price: true } },
    },
  },
} as const;

/** GET /api/transactions */
export const listTransactions = asyncHandler(async (req: Request, res: Response) => {
  const { status, periodMonth, periodYear, customerId, search } = req.query as Record<
    string,
    string | undefined
  >;

  const transactions = await prisma.transaction.findMany({
    where: {
      ...(status ? { paymentStatus: status as never } : {}),
      ...(periodMonth ? { periodMonth: Number(periodMonth) } : {}),
      ...(periodYear ? { periodYear: Number(periodYear) } : {}),
      ...(customerId ? { customerId } : {}),
      ...(search
        ? {
            OR: [
              { invoiceNumber: { contains: search, mode: 'insensitive' } },
              { customer: { name: { contains: search, mode: 'insensitive' } } },
              { customer: { pppoeUsername: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    },
    include: TX_INCLUDE,
    orderBy: { createdAt: 'desc' },
  });

  res.json({ success: true, data: transactions });
});

/** GET /api/transactions/:id */
export const getTransaction = asyncHandler(async (req: Request, res: Response) => {
  const tx = await prisma.transaction.findUnique({
    where: { id: req.params.id },
    include: TX_INCLUDE,
  });
  if (!tx) throw NotFound('Transaksi tidak ditemukan');
  res.json({ success: true, data: tx });
});

/**
 * POST /api/transactions/generate
 * Generates monthly invoices for the given period.
 * Skips customers that already have an invoice for that period.
 */
export const generateInvoices = asyncHandler(async (req: Request, res: Response) => {
  const { periodMonth, periodYear, customerIds, onlyActive } = req.body as GenerateInvoicesInput;

  const { created, skipped, total } = await generateMonthlyInvoices({
    periodMonth,
    periodYear,
    customerIds,
    onlyActive,
  });

  if (total === 0) {
    throw BadRequest('Tidak ada pelanggan yang cocok untuk dibuatkan tagihan');
  }

  await logActivity({
    actor: req.admin!.email,
    action: 'GENERATE_INVOICES',
    entity: 'Transaction',
    detail: { created: created.length, skipped: skipped.length, periodMonth, periodYear },
  });

  res.status(201).json({
    success: true,
    data: { created, skipped, period: `${periodMonth}/${periodYear}` },
    message: `${created.length} tagihan dibuat, ${skipped.length} dilewati`,
  });
});

/**
 * POST /api/transactions/generate-auto
 * Runs the monthly billing engine immediately for the current period.
 * Equivalent to what the automatic cron does on the 1st of each month, so
 * admins can trigger billing on demand without waiting for the schedule.
 */
export const runAutoBilling = asyncHandler(async (req: Request, res: Response) => {
  const now = new Date();
  const periodMonth = req.body?.periodMonth ?? now.getMonth() + 1;
  const periodYear = req.body?.periodYear ?? now.getFullYear();

  const { created, skipped, total } = await generateMonthlyInvoices({
    periodMonth: Number(periodMonth),
    periodYear: Number(periodYear),
    onlyActive: true,
  });

  await logActivity({
    actor: req.admin!.email,
    action: 'BILLING_RUN_MANUAL',
    entity: 'Transaction',
    detail: { created: created.length, skipped: skipped.length, periodMonth, periodYear },
  });

  res.status(201).json({
    success: true,
    data: {
      created,
      skipped,
      total,
      period: `${periodMonth}/${periodYear}`,
    },
    message: `${created.length} tagihan dibuat, ${skipped.length} dilewati (periode ${periodMonth}/${periodYear})`,
  });
});

/**
 * POST /api/transactions/:id/manual-payment
 * Marks an invoice as paid manually (cash / transfer recorded by admin) and
 * reactivates the customer on the router through the resilient queue.
 */
export const manualPayment = asyncHandler(async (req: Request, res: Response) => {
  const { paymentMethod } = req.body as { paymentMethod: string };

  const tx = await prisma.transaction.findUnique({
    where: { id: req.params.id },
    include: { customer: { include: { package: true } } },
  });
  if (!tx) throw NotFound('Transaksi tidak ditemukan');
  if (tx.paymentStatus === 'SUCCESS') throw Conflict('Transaksi ini sudah lunas');

  /**
   * Claim the payment atomically.
   *
   * The `if (tx.paymentStatus === 'SUCCESS')` check above is only a friendly
   * early exit. Two admins (or a double-clicked button) can both pass it and
   * both reach the update, which would record the payment twice and enqueue two
   * router jobs. Guarding the write itself — `paymentStatus: { not: 'SUCCESS' }`
   * in the WHERE clause — means Postgres settles the race and only one request
   * matches. The loser is told the invoice is already paid instead of silently
   * overwriting `paidAt` and `paymentMethod`.
   */
  const claimed = await prisma.transaction.updateMany({
    where: { id: tx.id, paymentStatus: { not: 'SUCCESS' } },
    data: {
      paymentStatus: 'SUCCESS',
      invoiceStatus: 'PAID',
      paymentMethod: `MANUAL - ${paymentMethod}`,
      paidAt: new Date(),
    },
  });
  if (claimed.count === 0) throw Conflict('Transaksi ini sudah lunas');

  const updated = await prisma.transaction.findUniqueOrThrow({
    where: { id: tx.id },
    include: TX_INCLUDE,
  });

  await prisma.customer.update({ where: { id: tx.customerId }, data: { status: 'ACTIVE' } });

  const routerId = tx.customer.routerId;
  if (routerId) {
    const jobRecord = await prisma.mikrotikJob.create({
      data: {
        jobType: 'SET_PROFILE_AND_DISCONNECT',
        customerId: tx.customerId,
        routerId,
        payload: {
          username: tx.customer.pppoeUsername,
          profile: tx.customer.package.mikrotikProfileName,
          reason: 'MANUAL_PAYMENT',
        },
      },
    });
    const bullJobId = await enqueueMikrotikJob({
      jobRecordId: jobRecord.id,
      jobType: 'SET_PROFILE_AND_DISCONNECT',
      routerId,
      customerId: tx.customerId,
      username: tx.customer.pppoeUsername,
      profile: tx.customer.package.mikrotikProfileName,
    });
    await prisma.mikrotikJob.update({
      where: { id: jobRecord.id },
      data: { bullJobId: bullJobId ?? null },
    });
  }

  await logActivity({
    actor: req.admin!.email,
    action: 'MANUAL_PAYMENT',
    entity: 'Transaction',
    entityId: tx.id,
    detail: { invoiceNumber: tx.invoiceNumber, paymentMethod },
  });

  res.json({ success: true, data: updated, message: 'Pembayaran berhasil dicatat' });
});

/** DELETE /api/transactions/:id */
export const deleteTransaction = asyncHandler(async (req: Request, res: Response) => {
  const tx = await prisma.transaction.findUnique({ where: { id: req.params.id } });
  if (!tx) throw NotFound('Transaksi tidak ditemukan');
  if (tx.paymentStatus === 'SUCCESS') {
    throw Conflict('Transaksi yang sudah lunas tidak dapat dihapus');
  }

  await prisma.transaction.delete({ where: { id: tx.id } });
  await logActivity({
    actor: req.admin!.email,
    action: 'DELETE_TRANSACTION',
    entity: 'Transaction',
    entityId: tx.id,
  });

  res.json({ success: true, message: 'Transaksi dihapus' });
});
