import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { CustomerService } from '../services/CustomerService.js';

export class CustomerController {
  constructor(private readonly service: CustomerService) {}

  list = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const query = request.query as {
      search?: string;
      status?: string;
      isolateStatus?: string;
      planId?: string;
      limit?: string;
      offset?: string;
    };

    const limit = query.limit ? Number(query.limit) : 20;
    const offset = query.offset ? Number(query.offset) : 0;
    const planId = query.planId && /^\d+$/.test(query.planId) ? BigInt(query.planId) : undefined;

    const result = await this.service.listCustomers({
      search: query.search,
      status: query.status,
      isolateStatus: query.isolateStatus,
      planId,
      limit,
      offset,
    });

    reply.code(200).send(result);
  };

  getById = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id || params.id.trim() === '') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'Parameter ID pelanggan wajib diisi');
    }

    const customer = await this.service.getCustomerByPublicId(params.id.trim());
    reply.code(200).send({ data: customer });
  };

  create = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = request.body as {
      customerCode?: string;
      fullName?: string;
      phone?: string;
      email?: string;
      serviceType?: string;
      planId?: string | number;
      pppoeUsername?: string;
      pppoePassword?: string;
      address?: string;
      networkRouterId?: string | number;
      agentId?: string | number;
      subscriptionEndDate?: string;
    };

    if (!body.fullName || !body.phone || body.planId === undefined) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Field fullName, phone, dan planId wajib diisi',
      );
    }

    const planId = BigInt(body.planId);
    const networkRouterId = body.networkRouterId ? BigInt(body.networkRouterId) : null;
    const agentId =
      body.agentId !== undefined &&
      body.agentId !== null &&
      String(body.agentId).trim() !== '' &&
      /^\d+$/.test(String(body.agentId))
        ? BigInt(String(body.agentId))
        : null;

    const created = await this.service.createCustomer({
      customerCode: body.customerCode,
      fullName: body.fullName,
      phone: body.phone,
      email: body.email,
      serviceType: body.serviceType,
      planId,
      pppoeUsername: body.pppoeUsername,
      pppoePassword: body.pppoePassword,
      address: body.address,
      networkRouterId,
      agentId,
      subscriptionEndDate: body.subscriptionEndDate ?? null,
    });

    reply.code(201).send({ data: created });
  };

  update = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = request.body as {
      fullName?: string;
      phone?: string;
      email?: string;
      planId?: string | number;
      pppoeUsername?: string;
      pppoePassword?: string;
      address?: string;
      networkRouterId?: string | number;
      subscriptionEndDate?: string;
    };

    if (!params.id || params.id.trim() === '') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'Parameter ID pelanggan wajib diisi');
    }

    if (!body.fullName || !body.phone || body.planId === undefined) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Field fullName, phone, dan planId wajib diisi',
      );
    }

    const updated = await this.service.updateCustomer(params.id.trim(), {
      fullName: body.fullName,
      phone: body.phone,
      email: body.email,
      planId: BigInt(body.planId),
      pppoeUsername: body.pppoeUsername,
      pppoePassword: body.pppoePassword,
      address: body.address,
      networkRouterId: body.networkRouterId ? BigInt(body.networkRouterId) : null,
      subscriptionEndDate: body.subscriptionEndDate ?? null,
    });

    reply.code(200).send({ data: updated });
  };

  updateStatus = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = request.body as { status?: string };

    if (!params.id || params.id.trim() === '') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'Parameter ID pelanggan wajib diisi');
    }

    if (!body.status || typeof body.status !== 'string') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Field status wajib diisi');
    }

    const updated = await this.service.updateCustomerStatus(params.id.trim(), body.status.trim());
    reply.code(200).send({ data: updated });
  };

  remove = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id || params.id.trim() === '') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'Parameter ID pelanggan wajib diisi');
    }

    const result = await this.service.deleteCustomer(params.id.trim());
    reply.code(200).send({ data: result });
  };
}