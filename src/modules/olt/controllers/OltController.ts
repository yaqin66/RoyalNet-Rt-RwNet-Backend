import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { OltMonitoringService } from '../services/OltMonitoringService.js';

export class OltController {
  constructor(private readonly service: OltMonitoringService) {}

  listOlts = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const res = await this.service.listOlts();
    reply.code(200).send(res);
  };

  listReadings = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const res = await this.service.listReadings();
    reply.code(200).send(res);
  };

  ingestReading = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      customerId?: string | number;
      oltId?: string | number;
      oltPortId?: string | number;
      rxPowerDbm?: number;
      txPowerDbm?: number;
      opticalStatus?: 'ok' | 'warning' | 'critical' | 'los' | 'unreachable';
    };

    if (
      !body.customerId ||
      !body.oltId ||
      body.rxPowerDbm === undefined ||
      !body.opticalStatus
    ) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Field customerId, oltId, rxPowerDbm, dan opticalStatus wajib diisi',
      );
    }

    const res = await this.service.ingestReading({
      customerId: BigInt(String(body.customerId)),
      oltId: BigInt(String(body.oltId)),
      oltPortId: body.oltPortId ? BigInt(String(body.oltPortId)) : undefined,
      rxPowerDbm: Number(body.rxPowerDbm),
      txPowerDbm: body.txPowerDbm !== undefined ? Number(body.txPowerDbm) : undefined,
      opticalStatus: body.opticalStatus,
    });

    reply.code(201).send({ data: res });
  };

  listCachedCdataOnus = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const query = (request.query ?? {}) as { host?: string };
    const res = await this.service.listCachedOnus(query.host);
    reply.code(200).send(res);
  };

  fetchCdataOnus = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      host?: string;
      community?: string;
    };

    const res = await this.service.fetchCdataOnus({
      host: body.host,
      community: body.community,
    });

    reply.code(200).send(res);
  };
}