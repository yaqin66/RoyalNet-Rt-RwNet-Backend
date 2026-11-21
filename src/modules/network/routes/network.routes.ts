import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from '../../../core/http/authGuard.js';
import type { NetworkController } from '../controllers/NetworkController.js';

export interface NetworkRouteDeps {
  readonly requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function registerNetworkRoutes(
  app: FastifyInstance,
  controller: NetworkController,
  deps: NetworkRouteDeps,
): void {
  app.get(
    '/network/routers',
    { preHandler: [deps.requireAuth, requirePermission('network:read')] },
    controller.listRouters,
  );
  app.get(
    '/network/outbox',
    { preHandler: [deps.requireAuth, requirePermission('network:read')] },
    controller.listOutbox,
  );
  app.get(
    '/network/jobs',
    { preHandler: [deps.requireAuth, requirePermission('network:read')] },
    controller.listJobs,
  );
  app.post(
    '/network/outbox/publish-once',
    { preHandler: [deps.requireAuth, requirePermission('network:write')] },
    controller.publishOnce,
  );
  app.patch(
    '/network/routers/:id/active',
    { preHandler: [deps.requireAuth, requirePermission('network:write')] },
    controller.toggleRouterActive,
  );
  app.post(
    '/network/routers/:id/probe',
    { preHandler: [deps.requireAuth, requirePermission('network:write')] },
    controller.enqueueProbe,
  );
  app.post(
    '/network/actions',
    { preHandler: [deps.requireAuth, requirePermission('network:write')] },
    controller.enqueueAction,
  );
  app.get(
    '/network/routers/:routerId/ppp-secrets',
    { preHandler: [deps.requireAuth, requirePermission('network:read')] },
    controller.listPppSecrets,
  );
  app.get(
    '/network/routers/:routerId/ppp-active',
    { preHandler: [deps.requireAuth, requirePermission('network:read')] },
    controller.listPppActive,
  );
  app.post(
    '/network/routers/:routerId/ppp-active/kick',
    { preHandler: [deps.requireAuth, requirePermission('network:write')] },
    controller.kickPppActive,
  );
  app.get(
    '/network/routers/:routerId/traffic/:interfaceName',
    { preHandler: [deps.requireAuth, requirePermission('network:read')] },
    controller.getInterfaceTraffic,
  );
  app.get(
    '/network/suspensions',
    { preHandler: [deps.requireAuth, requirePermission('network:read')] },
    controller.listSuspensions,
  );
  app.post(
    '/network/suspensions/promise-to-pay',
    { preHandler: [deps.requireAuth, requirePermission('network:write')] },
    controller.grantPromiseToPay,
  );
  app.post(
    '/network/suspensions/isolate',
    { preHandler: [deps.requireAuth, requirePermission('network:write')] },
    controller.manualIsolate,
  );
  app.get(
    '/network/speed-boosts',
    { preHandler: [deps.requireAuth, requirePermission('network:read')] },
    controller.listSpeedBoosts,
  );
  app.post(
    '/network/speed-boosts',
    { preHandler: [deps.requireAuth, requirePermission('network:write')] },
    controller.createSpeedBoost,
  );
  app.post(
    '/network/speed-boosts/:id/cancel',
    { preHandler: [deps.requireAuth, requirePermission('network:write')] },
    controller.cancelSpeedBoost,
  );
}



