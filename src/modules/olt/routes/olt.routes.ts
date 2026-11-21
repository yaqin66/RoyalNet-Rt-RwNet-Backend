import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from '../../../core/http/authGuard.js';
import type { OltController } from '../controllers/OltController.js';

export interface OltRouteDeps {
  readonly requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function registerOltRoutes(
  app: FastifyInstance,
  controller: OltController,
  deps: OltRouteDeps,
): void {
  app.get(
    '/olt/devices',
    { preHandler: [deps.requireAuth, requirePermission('olt:read')] },
    controller.listOlts,
  );
  app.get(
    '/olt/readings',
    { preHandler: [deps.requireAuth, requirePermission('olt:read')] },
    controller.listReadings,
  );
  app.post(
    '/olt/readings',
    { preHandler: [deps.requireAuth, requirePermission('olt:write')] },
    controller.ingestReading,
  );
  app.get(
    '/olt/cdata/onus',
    { preHandler: [deps.requireAuth, requirePermission('olt:read')] },
    controller.listCachedCdataOnus,
  );
  app.post(
    '/olt/cdata/fetch-onus',
    { preHandler: [deps.requireAuth, requirePermission('olt:read')] },
    controller.fetchCdataOnus,
  );
}