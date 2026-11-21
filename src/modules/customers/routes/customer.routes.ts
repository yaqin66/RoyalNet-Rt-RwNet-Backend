import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from '../../../core/http/authGuard.js';
import type { CustomerController } from '../controllers/CustomerController.js';

export interface CustomerRouteDeps {
  readonly requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function registerCustomerRoutes(
  app: FastifyInstance,
  controller: CustomerController,
  deps: CustomerRouteDeps,
): void {
  // Read routes (protected by auth & customer:read)
  app.get(
    '/customers',
    { preHandler: [deps.requireAuth, requirePermission('customer:read')] },
    controller.list,
  );
  app.get(
    '/customers/:id',
    { preHandler: [deps.requireAuth, requirePermission('customer:read')] },
    controller.getById,
  );

  // Write routes (protected by auth & customer:write)
  app.post(
    '/customers',
    { preHandler: [deps.requireAuth, requirePermission('customer:write')] },
    controller.create,
  );
  app.put(
    '/customers/:id',
    { preHandler: [deps.requireAuth, requirePermission('customer:write')] },
    controller.update,
  );
  app.patch(
    '/customers/:id/status',
    { preHandler: [deps.requireAuth, requirePermission('customer:write')] },
    controller.updateStatus,
  );
  app.delete(
    '/customers/:id',
    { preHandler: [deps.requireAuth, requirePermission('customer:write')] },
    controller.remove,
  );
}