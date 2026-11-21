import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from '../../../core/http/authGuard.js';
import type { RegistrationGisController } from '../controllers/RegistrationGisController.js';

export interface GisRouteDeps {
  readonly requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function registerGisRoutes(
  app: FastifyInstance,
  controller: RegistrationGisController,
  deps: GisRouteDeps,
): void {
  // Public endpoint untuk pendaftaran pelanggan mandiri
  app.post('/gis/self-registration', controller.selfRegister);
  app.get('/gis/optical-points', controller.listOpticalPoints);

  // Protected endpoint staf
  app.get(
    '/gis/leads',
    { preHandler: [deps.requireAuth, requirePermission('customer:read')] },
    controller.listLeads,
  );
  // Tambahkan pada gis.routes.ts:
  app.get(
    '/gis/topology',
    { preHandler: [deps.requireAuth, requirePermission('customer:read')] },
    controller.getTopology,
  );
  app.post(
    '/gis/nodes',
    { preHandler: [deps.requireAuth, requirePermission('olt:write')] },
    controller.createNode,
  );
  app.post(
    '/gis/map-customer',
    { preHandler: [deps.requireAuth, requirePermission('customer:write')] },
    controller.mapCustomer,
  );
  app.post(
    '/gis/servers',
    { preHandler: [deps.requireAuth, requirePermission('olt:write')] },
    controller.saveServer,
  );
  app.put(
    '/gis/nodes/:id',
    { preHandler: [deps.requireAuth, requirePermission('olt:write')] },
    controller.updateNode,
  );
  app.delete(
    '/gis/nodes/:id',
    { preHandler: [deps.requireAuth, requirePermission('olt:write')] },
    controller.deleteNode,
  );
  app.delete(
    '/gis/servers/:id',
    { preHandler: [deps.requireAuth, requirePermission('olt:write')] },
    controller.deleteServer,
  );
  app.delete(
    '/gis/map-customer/:customerId',
    { preHandler: [deps.requireAuth, requirePermission('customer:write')] },
    controller.unmapCustomer,
  );
}
