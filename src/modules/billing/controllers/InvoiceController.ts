// src/modules/billing/controllers/InvoiceController.ts
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { InvoiceService } from '../services/InvoiceService.js';
import type { AutoIsolirService } from '../services/AutoIsolirService.js';

export class InvoiceController {
  constructor(
    private readonly service: InvoiceService,
    private readonly autoIsolirService?: AutoIsolirService,
  ) {}

  list = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const query = request.query as {
      customerId?: string;
      status?: string;
      invoiceType?: string;
      search?: string;
      limit?: string;
      offset?: string;
    };

    const limit = query.limit ? Number(query.limit) : 20;
    const offset = query.offset ? Number(query.offset) : 0;
    const customerId = query.customerId && /^\d+$/.test(query.customerId) ? BigInt(query.customerId) : undefined;

    const result = await this.service.listInvoices({
      customerId,
      status: query.status,
      invoiceType: query.invoiceType,
      search: query.search,
      limit,
      offset,
    });

    reply.code(200).send(result);
  };

  getByNumber = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { number?: string };
    if (!params.number || params.number.trim() === '') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'Nomor invoice wajib disertakan');
    }

    const invoice = await this.service.getInvoiceByNumber(params.number.trim());
    reply.code(200).send({ data: invoice });
  };

  issue = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = request.body as {
      customerPublicId?: string;
      invoiceType?: 'monthly' | 'installation' | 'prorate';
      periodStart?: string;
      periodEnd?: string;
      paymentMethod?: 'bank_transfer' | 'va_midtrans' | 'qris' | 'cash' | 'agent_wallet';
      discountIdr?: string | number;
      notes?: string;
    };

    if (!body.customerPublicId || !body.invoiceType || !body.periodStart || !body.periodEnd) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Field customerPublicId, invoiceType, periodStart, dan periodEnd wajib diisi',
      );
    }

    const created = await this.service.issueInvoice({
      customerPublicId: body.customerPublicId,
      invoiceType: body.invoiceType,
      periodStart: body.periodStart,
      periodEnd: body.periodEnd,
      paymentMethod: body.paymentMethod,
      discountIdr: body.discountIdr ? BigInt(body.discountIdr) : 0n,
      notes: body.notes,
    });

    reply.code(201).send({ data: created });
  };

  cancel = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const params = request.params as { id?: string };
    const body = request.body as { reason?: string };

    if (!params.id || !/^\d+$/.test(params.id)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'Parameter ID invoice harus bilangan bulat');
    }

    const cancelled = await this.service.cancelInvoice(BigInt(params.id), body.reason || 'Dibatalkan oleh staf');
    reply.code(200).send({ data: cancelled });
  };

  runAutoIsolir = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!this.autoIsolirService) {
      throw new AppError(ERROR_CODES.INTERNAL, 500, 'AutoIsolirService belum diinisialisasi');
    }
    const result = await this.autoIsolirService.processOverdueCustomers();
    reply.code(200).send({ data: result });
  };
}