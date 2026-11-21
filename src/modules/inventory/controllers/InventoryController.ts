import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { InventoryService } from '../services/InventoryService.js';
import type { DeviceStatus } from '../dao/InventoryDao.js';

export class InventoryController {
  constructor(private readonly service: InventoryService) {}

  getOverview = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const res = await this.service.getOverview();
    reply.code(200).send(res);
  };

  moveDevice = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = (request.body ?? {}) as {
      toStatus?: DeviceStatus;
      assignedCustomerId?: string | number;
      heldByUserId?: string | number;
      referenceNo?: string;
      notes?: string;
    };

    if (!params.id || !/^\d+$/.test(params.id) || !body.toStatus) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'ID perangkat dan toStatus tujuan wajib diisi',
      );
    }

    const assignedCustomerId =
      body.assignedCustomerId && /^\d+$/.test(String(body.assignedCustomerId))
        ? BigInt(String(body.assignedCustomerId))
        : null;
    const heldByUserId =
      body.heldByUserId && /^\d+$/.test(String(body.heldByUserId))
        ? BigInt(String(body.heldByUserId))
        : null;

    const res = await this.service.moveDevice({
      deviceId: BigInt(params.id),
      toStatus: body.toStatus,
      assignedCustomerId,
      heldByUserId,
      referenceNo: body.referenceNo,
      notes: body.notes,
    });

    reply.code(200).send({ data: res });
  };

  listStockItems = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const query = (request.query ?? {}) as {
      search?: string;
      status?: string;
      category?: string;
    };
    const data = await this.service.listStockItems(query);
    reply.code(200).send({ data });
  };

  createStockItem = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      category?: string;
      itemName?: string;
      brandModel?: string;
      serialNumber?: string;
      macAddress?: string;
      qty?: number;
      uom?: string;
      unitPrice?: number;
      status?: string;
      assignedCustomerCode?: string;
      notes?: string;
    };
    if (!body.itemName || body.qty === undefined || !body.uom || body.unitPrice === undefined) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Nama perangkat, Qty, UoM, dan Harga Satuan wajib diisi',
      );
    }
    const created = await this.service.createStockItem({
      category: body.category ?? 'device',
      itemName: body.itemName,
      brandModel: body.brandModel ?? null,
      serialNumber: body.serialNumber ?? null,
      macAddress: body.macAddress ?? null,
      qty: Number(body.qty),
      uom: body.uom,
      unitPrice: Number(body.unitPrice),
      status: body.status ?? 'in_stock',
      assignedCustomerCode: body.assignedCustomerCode ?? null,
      notes: body.notes ?? null,
    });
    reply.code(201).send({ data: created });
  };

  updateStockItem = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = (request.body ?? {}) as {
      category?: string;
      itemName?: string;
      brandModel?: string;
      serialNumber?: string;
      macAddress?: string;
      qty?: number;
      uom?: string;
      unitPrice?: number;
      status?: string;
      assignedCustomerCode?: string;
      notes?: string;
    };
    if (
      !params.id ||
      !body.itemName ||
      body.qty === undefined ||
      !body.uom ||
      body.unitPrice === undefined
    ) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'ID, Nama perangkat, Qty, UoM, dan Harga Satuan wajib diisi',
      );
    }
    const updated = await this.service.updateStockItem(params.id, {
      category: body.category,
      itemName: body.itemName,
      brandModel: body.brandModel ?? null,
      serialNumber: body.serialNumber ?? null,
      macAddress: body.macAddress ?? null,
      qty: Number(body.qty),
      uom: body.uom,
      unitPrice: Number(body.unitPrice),
      status: body.status,
      assignedCustomerCode: body.assignedCustomerCode ?? null,
      notes: body.notes ?? null,
    });
    if (!updated) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Item perangkat tidak ditemukan');
    }
    reply.code(200).send({ data: updated });
  };

  deleteStockItem = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    if (!params.id) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'ID perangkat wajib diisi');
    }
    await this.service.deleteStockItem(params.id);
    reply.code(200).send({ data: { success: true } });
  };
}