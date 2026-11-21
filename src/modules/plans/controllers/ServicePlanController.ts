import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { ServicePlanService } from '../services/ServicePlanService.js';

export class ServicePlanController {
  constructor(private readonly service: ServicePlanService) {}

  list = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const query = request.query as { serviceType?: string; isActive?: string };
    const isActive = query.isActive !== undefined ? query.isActive === 'true' : undefined;

    const plans = await this.service.listPlans({
      serviceType: query.serviceType,
      isActive,
    });
    reply.code(200).send({ data: plans });
  };

  getById = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const id = parseBigIntParam(params.id);
    const plan = await this.service.getPlanById(id);
    reply.code(200).send({ data: plan });
  };

  create = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = request.body as {
      kode?: string;
      nama?: string;
      serviceType?: string;
      speedDownKbps?: number;
      speedUpKbps?: number;
      mikrotikProfileName?: string;
      monthlyPriceIdr?: string | number;
      installationFeeIdr?: string | number;
      taxRatePercent?: number;
      sortOrder?: number;
    };

    if (!body.kode || !body.nama || !body.serviceType || !body.mikrotikProfileName) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Field kode, nama, serviceType, dan mikrotikProfileName wajib diisi',
      );
    }

    const created = await this.service.createPlan({
      kode: body.kode,
      nama: body.nama,
      serviceType: body.serviceType,
      speedDownKbps: Number(body.speedDownKbps || 0),
      speedUpKbps: Number(body.speedUpKbps || 0),
      mikrotikProfileName: body.mikrotikProfileName,
      monthlyPriceIdr: BigInt(body.monthlyPriceIdr ?? 0),
      installationFeeIdr: body.installationFeeIdr ? BigInt(body.installationFeeIdr) : 0n,
      taxRatePercent: body.taxRatePercent,
      sortOrder: body.sortOrder,
    });

    reply.code(201).send({ data: created });
  };

  toggleActive = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = request.body as { isActive?: boolean };
    const id = parseBigIntParam(params.id);

    if (typeof body.isActive !== 'boolean') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Field isActive (boolean) wajib diisi');
    }

    const updated = await this.service.setPlanActive(id, body.isActive);
    reply.code(200).send({ data: updated });
  };

  update = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const id = parseBigIntParam(params.id);
    const body = request.body as {
      nama?: string;
      speedDownKbps?: number;
      speedUpKbps?: number;
      mikrotikProfileName?: string;
      monthlyPriceIdr?: string | number;
      installationFeeIdr?: string | number;
      taxRatePercent?: number;
      sortOrder?: number;
    };

    if (!body.nama || !body.mikrotikProfileName) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Field nama dan mikrotikProfileName wajib diisi',
      );
    }

    const updated = await this.service.updatePlan(id, {
      nama: body.nama,
      speedDownKbps: Number(body.speedDownKbps || 0),
      speedUpKbps: Number(body.speedUpKbps || 0),
      mikrotikProfileName: body.mikrotikProfileName,
      monthlyPriceIdr: BigInt(body.monthlyPriceIdr ?? 0),
      installationFeeIdr: body.installationFeeIdr ? BigInt(body.installationFeeIdr) : 0n,
      taxRatePercent: body.taxRatePercent,
      sortOrder: body.sortOrder,
    });

    reply.code(200).send({ data: updated });
  };

  delete = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const id = parseBigIntParam(params.id);
    const res = await this.service.deletePlan(id);
    reply.code(200).send({ data: res });
  };
}


function parseBigIntParam(raw: string | undefined): bigint {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'Parameter ID harus bilangan bulat positif');
  }
  return BigInt(raw);
}
