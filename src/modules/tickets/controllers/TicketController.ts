import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { TicketService } from '../services/TicketService.js';

export class TicketController {
  constructor(private readonly service: TicketService) {}

  listTickets = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const res = await this.service.listTickets();
    reply.code(200).send(res);
  };

  createTicket = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as {
      customerId?: string | number;
      opticalPointId?: string | number;
      ticketSource?: 'customer' | 'auto_monitoring' | 'staff' | 'agent' | 'call_center';
      autoCreatedRule?: 'optical_los' | 'optical_low_rx' | 'pppoe_offline';
      dedupeKey?: string;
      judul?: string;
      deskripsi?: string;
      priority?: 'low' | 'medium' | 'high' | 'critical';
    };

    if (!body.judul || body.judul.trim() === '') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Judul tiket wajib diisi');
    }

    const customerId =
      body.customerId && /^\d+$/.test(String(body.customerId))
        ? BigInt(String(body.customerId))
        : undefined;
    const opticalPointId =
      body.opticalPointId && /^\d+$/.test(String(body.opticalPointId))
        ? BigInt(String(body.opticalPointId))
        : undefined;

    const ticket = await this.service.createTicket({
      customerId,
      opticalPointId,
      ticketSource: body.ticketSource ?? 'staff',
      autoCreatedRule: body.autoCreatedRule,
      dedupeKey: body.dedupeKey,
      judul: body.judul,
      deskripsi: body.deskripsi,
      priority: body.priority ?? 'medium',
    });

    reply.code(201).send({ data: ticket });
  };

  resolveTicket = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = (request.body ?? {}) as {
      resolutionNote?: string;
      consumablesUsed?: Array<{
        consumableId: string | number;
        warehouseId: string | number;
        qty: number;
      }>;
    };

    if (!params.id || !/^\d+$/.test(params.id) || !body.resolutionNote) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'ID tiket dan resolutionNote wajib diisi',
      );
    }

    const consumables = body.consumablesUsed?.map((c) => ({
      consumableId: BigInt(String(c.consumableId)),
      warehouseId: BigInt(String(c.warehouseId)),
      qty: Number(c.qty),
    }));

    const resolved = await this.service.resolveTicket({
      ticketId: BigInt(params.id),
      resolutionNote: body.resolutionNote,
      consumablesUsed: consumables,
    });

    reply.code(200).send({ data: resolved });
  };
}
