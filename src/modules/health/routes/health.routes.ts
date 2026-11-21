/**
 * Health routes.
 * Layer: routes -> controller (tidak ada SQL di sini).
 */
import type { FastifyInstance } from 'fastify';

import type { HealthController } from '../controllers/HealthController.js';

export function registerHealthRoutes(app: FastifyInstance, controller: HealthController): void {
  app.get('/health/live', controller.live);
  app.get('/health/ready', controller.ready);
}
