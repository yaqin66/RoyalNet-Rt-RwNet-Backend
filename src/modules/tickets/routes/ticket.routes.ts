import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from '../../../core/http/authGuard.js';
import type { TicketController } from '../controllers/TicketController.js';

export interface TicketRouteDeps {
  readonly requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function registerTicketRoutes(
  app: FastifyInstance,
  controller: TicketController,
  deps: TicketRouteDeps,
): void {
  app.get(
    '/tickets',
    { preHandler: [deps.requireAuth, requirePermission('ticket:read')] },
    controller.listTickets,
  );
  app.post(
    '/tickets',
    { preHandler: [deps.requireAuth, requirePermission('ticket:write')] },
    controller.createTicket,
  );
  app.post(
    '/tickets/:id/resolve',
    { preHandler: [deps.requireAuth, requirePermission('ticket:write')] },
    controller.resolveTicket,
  );
}
