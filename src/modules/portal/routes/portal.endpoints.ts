import type { FastifyInstance } from 'fastify';
import type { PortalController } from '../controllers/PortalController.js';

export interface PortalRouteDeps {
  readonly requireCustomerAuth: (
    request: import('fastify').FastifyRequest,
    reply: import('fastify').FastifyReply,
  ) => Promise<void>;
}

export function registerPortalRoutes(
  app: FastifyInstance,
  controller: PortalController,
  deps: PortalRouteDeps,
): void {
  app.post('/portal/auth/login', controller.login);
  app.get('/portal/me', { preHandler: [deps.requireCustomerAuth] }, controller.me);
  app.get('/portal/me/grace', { preHandler: [deps.requireCustomerAuth] }, controller.grace);
  app.get('/portal/me/invoices', { preHandler: [deps.requireCustomerAuth] }, controller.invoices);
  app.get(
    '/portal/me/invoices/:invoiceId',
    { preHandler: [deps.requireCustomerAuth] },
    controller.invoiceById,
  );
  app.get('/portal/me/usage', { preHandler: [deps.requireCustomerAuth] }, controller.usage);
  app.get('/portal/me/tickets', { preHandler: [deps.requireCustomerAuth] }, controller.tickets);
  app.post('/portal/me/tickets', { preHandler: [deps.requireCustomerAuth] }, controller.createTicket);
}