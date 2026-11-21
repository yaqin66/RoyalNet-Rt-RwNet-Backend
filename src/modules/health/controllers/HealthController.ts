/**
 * Health controller — satu-satunya modul di Fase 1.
 * ---------------------------------------------------------------------------
 * /health/live  : proses hidup. Tidak menyentuh DB.
 * /health/ready : siap melayani. Cek DB dengan timeout (default 2s).
 *
 * Keamanan: response TIDAK pernah memuat DATABASE_URL atau credential.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { Logger } from '../../../core/logger.js';
import { checkDatabase } from '../../../core/database/pool.js';
import type { QueryablePool } from '../../../core/database/pool.js';

export interface HealthControllerDeps {
  readonly pool: Pick<QueryablePool, 'query'>;
  readonly logger: Logger;
  readonly readinessTimeoutMs?: number;
}

const startedAt = Date.now();

export class HealthController {
  constructor(private readonly deps: HealthControllerDeps) {}

  live = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    reply.code(200).send({
      status: 'ok',
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    });
  };

  ready = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const result = await checkDatabase(this.deps.pool, this.deps.readinessTimeoutMs ?? 2000);

    if (result.ok) {
      reply.code(200).send({ status: 'ready', checks: { database: 'up' } });
      return;
    }

    // Alasan disanitasi: hanya pesan error, tanpa connection string.
    this.deps.logger.warn({
      msg: 'readiness_check_failed',
      request_id: request.id,
      reason: result.reason,
    });

    reply.code(503).send({
      status: 'not_ready',
      checks: { database: 'down' },
      reason: result.reason,
    });
  };
}
