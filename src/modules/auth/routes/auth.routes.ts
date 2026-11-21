/**
 * Auth routes.
 * - Login/refresh/logout TIDAK memerlukan access token.
 * - /auth/me dilindungi requireAuth.
 */
import type { FastifyInstance } from 'fastify';

import type { AuthController } from '../controllers/AuthController.js';

export interface AuthRouteDeps {
  readonly requireAuth: (
    request: import('fastify').FastifyRequest,
    reply: import('fastify').FastifyReply,
  ) => Promise<void>;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  controller: AuthController,
  deps: AuthRouteDeps,
): void {
  app.post('/auth/login', controller.login);
  app.post('/auth/refresh', controller.refresh);
  app.post('/auth/logout', controller.logout);
  app.get('/auth/me', { preHandler: [deps.requireAuth] }, controller.me);
}
