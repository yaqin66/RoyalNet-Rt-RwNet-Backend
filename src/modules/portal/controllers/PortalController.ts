/**
 * PortalController — request/response layer portal pelanggan.
 * TIDAK ada SQL & aturan bisnis di sini (hanya validasi bentuk input).
 */
import type { FastifyReply, FastifyRequest } from 'fastify';

import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import { getPortalCustomer } from '../routes/portal.routes.js';
import type { PortalService } from '../services/PortalService.js';

interface PortalLoginBody {
  readonly customerCode?: unknown;
  readonly password?: unknown;
}

interface PortalCreateTicketBody {
  readonly judul?: unknown;
  readonly deskripsi?: unknown;
  readonly priority?: unknown;
}

export class PortalController {
  constructor(private readonly service: PortalService) {}

  login = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as PortalLoginBody;
    const customerCode = typeof body.customerCode === 'string' ? body.customerCode.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (customerCode === '' || password === '') {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'customerCode dan password wajib diisi',
      );
    }

    const result = await this.service.login({
      customerCode,
      password,
      clientIp: request.ip,
      userAgent: headerString(request.headers['user-agent']),
      requestId: request.id,
    });

    reply.code(200).send(result);
  };

  me = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const auth = getPortalCustomer(request);
    const profile = await this.service.getProfile(auth.publicId);
    reply.code(200).send({ profile });
  };

  grace = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const auth = getPortalCustomer(request);
    const grace = await this.service.getGrace(auth.publicId);
    reply.code(200).send({ grace });
  };

  invoices = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const auth = getPortalCustomer(request);
    const invoices = await this.service.listInvoices(auth.publicId);
    reply.code(200).send({ invoices });
  };

  invoiceById = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const auth = getPortalCustomer(request);
    const params = (request.params ?? {}) as { invoiceId?: unknown };
    const raw = typeof params.invoiceId === 'string' ? params.invoiceId.trim() : '';

    if (!/^\d+$/.test(raw)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'invoiceId tidak valid');
    }

    const invoice = await this.service.getInvoice(auth.publicId, BigInt(raw));
    reply.code(200).send({ invoice });
  };

  usage = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const auth = getPortalCustomer(request);
    const usage = await this.service.getUsage(auth.publicId);
    reply.code(200).send({ usage });
  };

  tickets = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const auth = getPortalCustomer(request);
    const tickets = await this.service.listTickets(auth.publicId);
    reply.code(200).send({ tickets });
  };

  createTicket = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const auth = getPortalCustomer(request);
    const body = (request.body ?? {}) as PortalCreateTicketBody;
    const judul = typeof body.judul === 'string' ? body.judul.trim() : '';
    const deskripsi = typeof body.deskripsi === 'string' ? body.deskripsi.trim() : null;
    const priority = typeof body.priority === 'string' ? body.priority.trim() : 'medium';

    if (judul === '') {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Judul keluhan wajib diisi');
    }

    const ticket = await this.service.createTicket(auth.publicId, {
      judul,
      deskripsi,
      priority,
      clientIp: request.ip,
      requestId: request.id,
    });

    reply.code(201).send({ ticket });
  };
}

function headerString(value: string | string[] | undefined): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[0] ?? null;
  return null;
}