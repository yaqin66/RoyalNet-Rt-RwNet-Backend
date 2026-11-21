// src/modules/whatsapp/routes/whatsapp.routes.ts
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from '../../../core/http/authGuard.js';
import type { WhatsAppGatewayController } from '../controllers/WhatsAppGatewayController.js';

export function registerWhatsAppRoutes(
  app: FastifyInstance,
  controller: WhatsAppGatewayController,
  deps: { requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void> },
): void {
  app.get(
    '/whatsapp/config',
    { preHandler: [deps.requireAuth, requirePermission('billing:read')] },
    controller.getConfig,
  );
  app.put(
    '/whatsapp/config',
    { preHandler: [deps.requireAuth, requirePermission('billing:write')] },
    controller.saveConfig,
  );
  app.get(
    '/whatsapp/logs',
    { preHandler: [deps.requireAuth, requirePermission('billing:read')] },
    controller.listLogs,
  );
  app.post(
    '/whatsapp/test',
    { preHandler: [deps.requireAuth, requirePermission('billing:write')] },
    controller.sendTest,
  );
  app.post(
    '/whatsapp/run-reminders',
    { preHandler: [deps.requireAuth, requirePermission('billing:write')] },
    controller.triggerRemindersNow,
  );
}