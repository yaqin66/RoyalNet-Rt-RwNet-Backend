// src/modules/finance/routes/finance.routes.ts
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requirePermission } from '../../../core/http/authGuard.js';
import type { FinanceReportController } from '../controllers/FinanceReportController.js';

export function registerFinanceRoutes(
  app: FastifyInstance,
  controller: FinanceReportController,
  deps: { requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void> },
): void {
  app.get(
    '/finance/profit-loss',
    { preHandler: [deps.requireAuth, requirePermission('billing:read')] },
    controller.getProfitLoss,
  );
  app.get(
    '/finance/expenses',
    { preHandler: [deps.requireAuth, requirePermission('billing:read')] },
    controller.listExpenses,
  );
  app.post(
    '/finance/expenses',
    { preHandler: [deps.requireAuth, requirePermission('billing:write')] },
    controller.createExpense,
  );
  app.put(
    '/finance/expenses/:id',
    { preHandler: [deps.requireAuth, requirePermission('billing:write')] },
    controller.updateExpense,
  );
  app.delete(
    '/finance/expenses/:id',
    { preHandler: [deps.requireAuth, requirePermission('billing:write')] },
    controller.deleteExpense,
  );
}