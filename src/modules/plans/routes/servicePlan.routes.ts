import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from '../../../core/http/authGuard.js';
import type { ServicePlanController } from '../controllers/ServicePlanController.js';

export interface PlanRouteDeps {
  readonly requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function registerServicePlanRoutes(
  app: FastifyInstance,
  controller: ServicePlanController,
  deps: PlanRouteDeps,
): void {
  // Read routes
  app.get('/service-plans', controller.list);
  app.get('/service-plans/:id', controller.getById);

  // Write routes (protected by auth & customer:write / billing:write)
  app.post(
    '/service-plans',
    { preHandler: [deps.requireAuth, requirePermission('customer:write')] },
    controller.create,
  );
  app.patch(
    '/service-plans/:id/active',
    { preHandler: [deps.requireAuth, requirePermission('customer:write')] },
    controller.toggleActive,
  );
  app.put(
    '/service-plans/:id',
    { preHandler: [deps.requireAuth, requirePermission('customer:write')] },
    controller.update,
  );
  app.delete(
    '/service-plans/:id',
    { preHandler: [deps.requireAuth, requirePermission('customer:write')] },
    controller.delete,
  );
}

