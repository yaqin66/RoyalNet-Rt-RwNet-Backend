// src/modules/billing/routes/invoice.routes.ts
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from '../../../core/http/authGuard.js';
import type { InvoiceController } from '../controllers/InvoiceController.js';

export interface InvoiceRouteDeps {
  readonly requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function registerInvoiceRoutes(
  app: FastifyInstance,
  controller: InvoiceController,
  deps: InvoiceRouteDeps,
): void {
  app.get(
    '/invoices',
    { preHandler: [deps.requireAuth, requirePermission('invoice:read')] },
    controller.list,
  );
  app.get(
    '/invoices/:number',
    { preHandler: [deps.requireAuth, requirePermission('invoice:read')] },
    controller.getByNumber,
  );
  app.post(
    '/invoices',
    { preHandler: [deps.requireAuth, requirePermission('invoice:write')] },
    controller.issue,
  );
  app.post(
    '/invoices/auto-isolir/run',
    { preHandler: [deps.requireAuth, requirePermission('invoice:write')] },
    controller.runAutoIsolir,
  );
  app.patch(
    '/invoices/:id/cancel',
    { preHandler: [deps.requireAuth, requirePermission('invoice:write')] },
    controller.cancel,
  );
}