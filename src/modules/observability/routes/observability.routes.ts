import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from '../../../core/http/authGuard.js';
import type { ObservabilityController } from '../controllers/ObservabilityController.js';

export interface ObservabilityRouteDeps {
  readonly requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function registerObservabilityRoutes(
  app: FastifyInstance,
  controller: ObservabilityController,
  deps: ObservabilityRouteDeps,
): void {
  app.get(
    '/system/metrics',
    { preHandler: [deps.requireAuth, requirePermission('customer:read')] },
    controller.getMetrics,
  );
  app.get(
    '/notifications/whatsapp',
    { preHandler: [deps.requireAuth, requirePermission('customer:read')] },
    controller.listWhatsappMessages,
  );
}
