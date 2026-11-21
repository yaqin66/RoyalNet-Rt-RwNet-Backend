import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from '../../../core/http/authGuard.js';
import type { PaymentWebhookController } from '../controllers/PaymentWebhookController.js';

export interface PaymentRouteDeps {
  readonly requireAuth?: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function registerPaymentWebhookRoutes(
  app: FastifyInstance,
  controller: PaymentWebhookController,
  deps?: PaymentRouteDeps,
): void {
  // Webhook endpoints dipanggil langsung oleh server provider (diverifikasi via signature)
  app.post('/webhooks/payments/midtrans', controller.midtrans);
  app.post('/webhooks/payments/moota', controller.moota);
  app.post('/webhooks/payments/cekmutasi', controller.cekmutasi);

  // Endpoint dashboard (RBAC)
  const requireAuth = deps?.requireAuth ?? (async () => {});
  app.get(
    '/payments',
    { preHandler: [requireAuth, requirePermission('invoice:read')] },
    controller.list,
  );
  app.post(
    '/payments/manual',
    { preHandler: [requireAuth, requirePermission('payment:write')] },
    controller.recordManual,
  );
}

