import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import { requirePermission } from '../../../core/http/authGuard.js';
import { verifyAgentAccessToken } from '../../auth/services/tokenService.js';
import type { AgentController } from '../controllers/AgentController.js';

export interface AgentRouteDeps {
  readonly requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

async function requireAgentAuth(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const authHeader = request.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Token login agen wajib disertakan');
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const payload = verifyAgentAccessToken(token);
  (request as FastifyRequest & { agentPublicId?: string }).agentPublicId = payload.sub;
}

export function registerAgentRoutes(
  app: FastifyInstance,
  controller: AgentController,
  deps: AgentRouteDeps,
): void {
  // Portal Mandiri Mitra Agen
  app.post('/agent-portal/auth/login', controller.portalLogin);
  app.get('/agent-portal/me', { preHandler: [requireAgentAuth] }, controller.portalMe);
  app.post('/agent-portal/withdraw', { preHandler: [requireAgentAuth] }, controller.portalWithdraw);

  // Admin Management Mitra Agen & Wallet
  app.get(
    '/agents',
    { preHandler: [deps.requireAuth, requirePermission('wallet:read')] },
    controller.listAgents,
  );
  app.post(
    '/agents',
    { preHandler: [deps.requireAuth, requirePermission('wallet:write')] },
    controller.createAgent,
  );
  app.put(
    '/agents/:id',
    { preHandler: [deps.requireAuth, requirePermission('wallet:write')] },
    controller.updateAgent,
  );
  app.delete(
    '/agents/:id',
    { preHandler: [deps.requireAuth, requirePermission('wallet:write')] },
    controller.deleteAgent,
  );
  app.post(
    '/agents/:id/reset-password',
    { preHandler: [deps.requireAuth, requirePermission('wallet:write')] },
    controller.resetAgentPassword,
  );
  app.get(
    '/agents/:id/wallet',
    { preHandler: [deps.requireAuth, requirePermission('wallet:read')] },
    controller.getWallet,
  );
  app.post(
    '/agents/:id/release-commissions',
    { preHandler: [deps.requireAuth, requirePermission('wallet:write')] },
    controller.releaseCommissions,
  );
  app.post(
    '/agents/:id/withdraw',
    { preHandler: [deps.requireAuth, requirePermission('wallet:write')] },
    controller.requestWithdrawal,
  );
  app.post(
    '/agents/withdrawals/:id/approve',
    { preHandler: [deps.requireAuth, requirePermission('wallet:write')] },
    controller.approveWithdrawal,
  );
  app.post(
    '/agents/withdrawals/:id/reject',
    { preHandler: [deps.requireAuth, requirePermission('wallet:write')] },
    controller.rejectWithdrawal,
  );
  app.get(
    '/agents/wallets/:id/audit',
    { preHandler: [deps.requireAuth, requirePermission('wallet:read')] },
    controller.auditWallet,
  );
}