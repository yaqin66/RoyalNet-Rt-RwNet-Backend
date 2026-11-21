import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { NetworkMonitoringService } from '../services/NetworkMonitoringService.js';

export class NetworkController {
  constructor(private readonly service: NetworkMonitoringService) {}

  listRouters = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const result = await this.service.listRouters();
    reply.code(200).send(result);
  };

  listOutbox = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const query = request.query as {
      state?: string;
      queueName?: string;
      limit?: string;
      offset?: string;
    };
    const result = await this.service.listOutboxEvents({
      state: query.state,
      queueName: query.queueName,
      limit: query.limit ? Number(query.limit) : 20,
      offset: query.offset ? Number(query.offset) : 0,
    });
    reply.code(200).send(result);
  };

  listJobs = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const query = request.query as {
      status?: string;
      actionType?: string;
      limit?: string;
      offset?: string;
    };
    const result = await this.service.listActionJobs({
      status: query.status,
      actionType: query.actionType,
      limit: query.limit ? Number(query.limit) : 20,
      offset: query.offset ? Number(query.offset) : 0,
    });
    reply.code(200).send(result);
  };

  publishOnce = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const batch = await this.service.triggerPublishOnce();
    reply.code(200).send({ data: batch });
  };

  toggleRouterActive = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = (request.body ?? {}) as { isActive?: boolean };
    if (!params.id || !/^\d+$/.test(params.id) || typeof body.isActive !== 'boolean') {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Parameter id router dan boolean isActive wajib diisi',
      );
    }
    const updated = await this.service.setRouterActive(BigInt(params.id), body.isActive);
    if (!updated) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Router tidak ditemukan');
    }
    reply.code(200).send({ data: updated });
  };

  enqueueAction = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      customerId?: string | number;
      actionType?: 'isolate' | 'unisolate' | 'provision' | 'mac_bind';
      macAddress?: string;
    };
    const allowed = ['isolate', 'unisolate', 'provision', 'mac_bind'];
    if (
      !body.customerId ||
      !/^\d+$/.test(String(body.customerId)) ||
      !body.actionType ||
      !allowed.includes(body.actionType)
    ) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Field customerId dan actionType (isolate|unisolate|provision|mac_bind) wajib valid',
      );
    }
    const queued = await this.service.enqueueCustomerAction({
      customerId: BigInt(String(body.customerId)),
      actionType: body.actionType,
      macAddress: body.macAddress,
    });
    reply.code(201).send({ data: queued });
  };

  enqueueProbe = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id || !/^\d+$/.test(params.id)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID router tidak valid');
    }
    const queued = await this.service.enqueueRouterProbe(BigInt(params.id));
    reply.code(201).send({ data: queued });
  };

  listPppSecrets = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { routerId?: string };
    if (!params.routerId || !/^\d+$/.test(params.routerId)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID router tidak valid');
    }
    const result = await this.service.listPppSecrets(BigInt(params.routerId));
    reply.code(200).send(result);
  };

  listPppActive = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { routerId?: string };
    if (!params.routerId || !/^\d+$/.test(params.routerId)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID router tidak valid');
    }
    const result = await this.service.listPppActiveSessions(BigInt(params.routerId));
    reply.code(200).send(result);
  };

  kickPppActive = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { routerId?: string };
    const body = (request.body ?? {}) as { username?: string };
    if (!params.routerId || !/^\d+$/.test(params.routerId)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID router tidak valid');
    }
    if (!body.username || typeof body.username !== 'string') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Field username wajib diisi');
    }
    const result = await this.service.kickPppActiveSession(BigInt(params.routerId), body.username);
    reply.code(200).send(result);
  };

  getInterfaceTraffic = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { routerId?: string; interfaceName?: string };
    if (!params.routerId || !/^\d+$/.test(params.routerId)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID router tidak valid');
    }
    if (!params.interfaceName) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Nama interface wajib diisi');
    }
    const result = await this.service.getInterfaceTraffic(BigInt(params.routerId), params.interfaceName);
    reply.code(200).send(result);
  };

  listSuspensions = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const result = await this.service.listSuspensions();
    reply.code(200).send(result);
  };

  grantPromiseToPay = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      customerId?: string | number;
      promiseDate?: string;
      notes?: string;
    };
    if (!body.customerId || !/^\d+$/.test(String(body.customerId))) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Field customerId wajib valid');
    }
    if (!body.promiseDate || !/^\d{4}-\d{2}-\d{2}$/.test(body.promiseDate)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Field promiseDate wajib format YYYY-MM-DD');
    }
    const result = await this.service.grantPromiseToPay({
      customerId: BigInt(String(body.customerId)),
      promiseDate: body.promiseDate,
      notes: body.notes,
    });
    reply.code(200).send(result);
  };

  manualIsolate = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      customerId?: string | number;
      reason?: string;
    };
    if (!body.customerId || !/^\d+$/.test(String(body.customerId))) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Field customerId wajib valid');
    }
    const result = await this.service.manualIsolate({
      customerId: BigInt(String(body.customerId)),
      reason: body.reason,
    });
    reply.code(200).send(result);
  };

  listSpeedBoosts = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const result = await this.service.listSpeedBoosts();
    reply.code(200).send(result);
  };

  createSpeedBoost = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      customerId?: string | number;
      boostProfileName?: string;
      durationHours?: number;
      notes?: string;
    };
    if (!body.customerId || !/^\d+$/.test(String(body.customerId))) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Field customerId wajib valid');
    }
    if (!body.boostProfileName || typeof body.boostProfileName !== 'string') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Field boostProfileName wajib diisi');
    }
    const durationHours = Number(body.durationHours) || 24;
    const result = await this.service.createSpeedBoost({
      customerId: BigInt(String(body.customerId)),
      boostProfileName: body.boostProfileName,
      durationHours,
      notes: body.notes,
    });
    reply.code(201).send(result);
  };

  cancelSpeedBoost = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id || !/^\d+$/.test(params.id)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID speed boost tidak valid');
    }
    const result = await this.service.cancelSpeedBoost(BigInt(params.id));
    reply.code(200).send(result);
  };
}



