import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { RegistrationGisService } from '../services/RegistrationGisService.js';

export class RegistrationGisController {
  constructor(private readonly service: RegistrationGisService) { }

  listOpticalPoints = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const res = await this.service.listOpticalPoints();
    reply.code(200).send(res);
  };

  listLeads = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const res = await this.service.listLeads();
    reply.code(200).send(res);
  };

  selfRegister = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      fullName?: string;
      phone?: string;
      address?: string;
      latitude?: number;
      longitude?: number;
      planId?: string | number;
      radiusMeters?: number;
    };

    if (
      !body.fullName ||
      !body.phone ||
      body.latitude === undefined ||
      body.longitude === undefined
    ) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Field fullName, phone, latitude, dan longitude wajib diisi',
      );
    }

    const planId = body.planId && /^\d+$/.test(String(body.planId)) ? BigInt(String(body.planId)) : undefined;

    const result = await this.service.submitSelfRegistration({
      fullName: body.fullName,
      phone: body.phone,
      address: body.address,
      latitude: Number(body.latitude),
      longitude: Number(body.longitude),
      planId,
      radiusMeters: body.radiusMeters ? Number(body.radiusMeters) : undefined,
    });

    reply.code(201).send({ data: result });
  };

  getTopology = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const data = await this.service.getFullTopology();
    reply.code(200).send({ data });
  };

  createNode = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
  const body = (request.body ?? {}) as {
    kode?: string;
    nama?: string;
    nodeType?: 'ODC' | 'ODP';
    parentKode?: string;
    oltKode?: string;
    ponPort?: string;
    totalPorts?: number;
    latitude?: number;
    longitude?: number;
    address?: string;
    routePath?: [number, number][];
  };
  if (!body.kode || !body.nama || !body.nodeType || body.latitude === undefined || body.longitude === undefined) {
    throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'kode, nama, nodeType, latitude, dan longitude wajib diisi');
  }
  try {
    const created = await this.service.createNode({
      kode: body.kode,
      nama: body.nama,
      nodeType: body.nodeType,
      parentKode: body.parentKode ?? null,
      oltKode: body.oltKode ?? 'olt-01',
      ponPort: body.ponPort ?? '0/1',
      totalPorts: Number(body.totalPorts ?? 8),
      latitude: Number(body.latitude),
      longitude: Number(body.longitude),
      address: body.address ?? null,
      routePath: body.routePath ?? null,
    });
    reply.code(201).send({ data: created });
  } catch (err) {
    const pgErr = err as { code?: string; detail?: string; message?: string };
    if (pgErr.code === '23505') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, `Kode node '${body.kode.toUpperCase()}' sudah terdaftar di database`);
    }
    throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, pgErr.detail || pgErr.message || 'Gagal menyimpan titik node');
  }
};

  mapCustomer = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      customerId?: string;
      opticalPointId?: string;
      latitude?: number;
      longitude?: number;
      routePath?: [number, number][];
    };
    if (!body.customerId || !body.opticalPointId || body.latitude === undefined || body.longitude === undefined) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'customerId, opticalPointId, latitude, dan longitude wajib diisi');
    }
    const res = await this.service.mapCustomerToOdp({
      customerId: String(body.customerId),
      opticalPointId: String(body.opticalPointId),
      latitude: Number(body.latitude),
      longitude: Number(body.longitude),
      routePath: body.routePath ?? null,
    });
    reply.code(200).send({ data: res });
  };

  saveServer = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      kode?: string;
      nama?: string;
      alamat?: string;
      latitude?: number;
      longitude?: number;
    };
    if (!body.kode || !body.nama || body.latitude === undefined || body.longitude === undefined) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'kode, nama, latitude, dan longitude wajib diisi',
      );
    }
    const saved = await this.service.saveServerPop({
      kode: body.kode,
      nama: body.nama,
      alamat: body.alamat ?? null,
      latitude: Number(body.latitude),
      longitude: Number(body.longitude),
    });
    reply.code(201).send({ data: saved });
  };

  updateNode = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = (request.body ?? {}) as {
      kode?: string;
      nama?: string;
      nodeType?: 'ODC' | 'ODP';
      parentKode?: string;
      oltKode?: string;
      ponPort?: string;
      totalPorts?: number;
      latitude?: number;
      longitude?: number;
      address?: string;
      status?: string;
      routePath?: [number, number][];
    };
    if (!params.id || !body.kode || !body.nama || !body.nodeType || body.latitude === undefined || body.longitude === undefined) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'ID, kode, nama, nodeType, latitude, dan longitude wajib diisi');
    }

    try {
      const updated = await this.service.updateNode(params.id, {
        kode: body.kode,
        nama: body.nama,
        nodeType: body.nodeType,
        parentKode: body.parentKode ?? null,
        oltKode: body.oltKode ?? 'olt-01',
        ponPort: body.ponPort ?? '0/1',
        totalPorts: Number(body.totalPorts ?? 8),
        latitude: Number(body.latitude),
        longitude: Number(body.longitude),
        address: body.address ?? null,
        status: body.status,
        routePath: body.routePath ?? null,
      });
      reply.code(200).send({ data: updated });
    } catch (err) {
      request.log.error({ err, params, body }, 'gis.updateNode failed');
      const pgErr = err as { code?: string; detail?: string; message?: string };
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        pgErr.detail || pgErr.message || 'Gagal memperbarui titik node',
      );
    }
  };

  deleteNode = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'ID node wajib diisi');
    }
    const res = await this.service.deleteNode(params.id);
    reply.code(200).send({ data: res });
  };

  deleteServer = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'ID server wajib diisi');
    }
    const res = await this.service.deleteServerPop(params.id);
    reply.code(200).send({ data: res });
  };

  unmapCustomer = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { customerId?: string };
    if (!params.customerId) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'ID pelanggan wajib diisi');
    }
    const res = await this.service.unmapCustomerFromOdp(params.customerId);
    reply.code(200).send({ data: res });
  };
}
