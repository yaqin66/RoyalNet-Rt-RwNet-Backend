import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ObservabilityService } from '../services/ObservabilityService.js';
import { WhatsappDao } from '../../notifications/dao/WhatsappDao.js';
import type { QueryablePool } from '../../../core/database/pool.js';

export class ObservabilityController {
  constructor(
    private readonly service: ObservabilityService,
    private readonly pool: Pick<QueryablePool, 'query'>,
  ) {}

  getMetrics = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const report = await this.service.getMetrics();
    reply.code(200).send({ data: report });
  };

  listWhatsappMessages = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const dao = new WhatsappDao(this.pool);
    const messages = await dao.listMessageLogs(40);
    reply.code(200).send({ data: messages });
  };
}
