import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from '../../../core/http/authGuard.js';
import type { InventoryController } from '../controllers/InventoryController.js';

export interface InventoryRouteDeps {
  readonly requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function registerInventoryRoutes(
  app: FastifyInstance,
  controller: InventoryController,
  deps: InventoryRouteDeps,
): void {
  app.get(
    '/inventory/overview',
    { preHandler: [deps.requireAuth, requirePermission('inventory:read')] },
    controller.getOverview,
  );
  app.post(
    '/inventory/devices/:id/move',
    { preHandler: [deps.requireAuth, requirePermission('inventory:write')] },
    controller.moveDevice,
  );
  app.get(
    '/inventory/stock-items',
    { preHandler: [deps.requireAuth, requirePermission('inventory:read')] },
    controller.listStockItems,
  );
  app.post(
    '/inventory/stock-items',
    { preHandler: [deps.requireAuth, requirePermission('inventory:write')] },
    controller.createStockItem,
  );
  app.put(
    '/inventory/stock-items/:id',
    { preHandler: [deps.requireAuth, requirePermission('inventory:write')] },
    controller.updateStockItem,
  );
  app.delete(
    '/inventory/stock-items/:id',
    { preHandler: [deps.requireAuth, requirePermission('inventory:write')] },
    controller.deleteStockItem,
  );
}