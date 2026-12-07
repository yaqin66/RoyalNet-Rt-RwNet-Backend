import type { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import { prisma } from '../config/prisma';
import { verifyMidtransSignature } from '../utils/crypto';
import { logActivity } from '../utils/activityLog';
import { enqueueMikrotikJob } from '../jobs/queues/mikrotik.queue';
import { createLogger } from '../utils/logger';

const log = createLogger('midtrans-webhook');

interface MidtransNotification {
  order_id: string;
  status_code: string;
  gross_amount: string;
  signature_key: string;
  transaction_status: string;
  fraud_status?: string;
  payment_type?: string;
  transaction_id?: string;
}

/**
 * POST /api/payment/callback
 *
 * Server-to-server Midtrans webhook.
 *  - Verifies the sha512 signature (403 when invalid).
 *  - On settlement/capture: marks the transaction SUCCESS, reactivates the
 *    customer and enqueues the MikroTik reactivation job.
 *  - Responds 200 OK immediately; router communication happens in the worker.
 */
export const midtransCallback = asyncHandler(async (req: Request, res: Response) => {
  const body = req.body as MidtransNotification;

  // 1. Security: signature verification.
  const validSignature = verifyMidtransSignature({
    orderId: body.order_id,
    statusCode: body.status_code,
    grossAmount: body.gross_amount,
    signatureKey: body.signature_key,
  });

  if (!validSignature) {
    log.warn('Signature tidak valid', { orderId: body.order_id });
    res.status(403).json({ success: false, message: 'Signature tidak valid' });
    return;
  }

  const tx = await prisma.transaction.findUnique({
    where: { invoiceNumber: body.order_id },
    include: { customer: { include: { package: true } } },
  });

  if (!tx) {
    // Unknown order: acknowledge so Midtrans stops retrying, but log it.
    log.warn('Transaksi tidak ditemukan, notifikasi diabaikan', { orderId: body.order_id });
    res.status(200).json({ success: true, message: 'Order tidak dikenal, diabaikan' });
    return;
  }

  const status = body.transaction_status;
  const isSettled = status === 'settlement' || status === 'capture';
  const isPending = status === 'pending';
  const isExpired = status === 'expire' || status === 'cancel';
  const isFailed = status === 'deny' || status === 'failure';

  // 2. Apply the status transition.
  if (isSettled) {
    /**
     * Atomically claim the settlement.
     *
     * The old code did `if (tx.paymentStatus !== 'SUCCESS') { update(...) }`.
     * Midtrans sends the same notification several times (and retries on any
     * non-2xx), so two requests could both read `PENDING`, both pass the guard,
     * and both run the reactivation — creating two MikroTik jobs and two activity
     * logs for one payment. Worse, the second run could re-activate a customer
     * who had since been isolated manually.
     *
     * `updateMany` with the previous status in the WHERE clause is a single
     * statement: Postgres locks the row, and only the first writer matches. The
     * loser gets `count: 0` and skips straight to the response, so the whole
     * transition happens exactly once.
     */
    const claimed = await prisma.transaction.updateMany({
      where: { id: tx.id, paymentStatus: { not: 'SUCCESS' } },
      data: {
        paymentStatus: 'SUCCESS',
        invoiceStatus: 'PAID',
        paymentMethod: body.payment_type ?? 'MIDTRANS',
        paidAt: new Date(),
      },
    });

    if (claimed.count === 0) {
      // Already settled by an earlier delivery — idempotent no-op.
      await logActivity({
        actor: 'system:midtrans',
        action: 'PAYMENT_CALLBACK_DUPLICATE',
        entity: 'Transaction',
        entityId: tx.id,
        detail: { status, orderId: body.order_id },
      });
      res.status(200).json({ success: true, message: 'Sudah diproses sebelumnya' });
      return;
    }

    // Reactivate the customer in DB immediately.
    await prisma.customer.update({
      where: { id: tx.customerId },
      data: { status: 'ACTIVE' },
    });

    // 3. Enqueue the router reactivation (do NOT await the router here).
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
            reason: 'PAYMENT_SETTLED',
            orderId: body.order_id,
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
  } else if (isPending) {
    await prisma.transaction.update({
      where: { id: tx.id },
      data: { paymentStatus: 'PENDING', paymentMethod: body.payment_type ?? tx.paymentMethod },
    });
  } else if (isExpired) {
    await prisma.transaction.update({
      where: { id: tx.id },
      data: { paymentStatus: 'EXPIRED', invoiceStatus: 'UNPAID' },
    });
  } else if (isFailed) {
    await prisma.transaction.update({
      where: { id: tx.id },
      data: { paymentStatus: 'FAILED' },
    });
  }

  await logActivity({
    actor: 'system:midtrans',
    action: 'PAYMENT_CALLBACK',
    entity: 'Transaction',
    entityId: tx.id,
    detail: { status, orderId: body.order_id, paymentType: body.payment_type },
  });

  // 4. Respond fast so Midtrans does not time out.
  res.status(200).json({ success: true });
});
