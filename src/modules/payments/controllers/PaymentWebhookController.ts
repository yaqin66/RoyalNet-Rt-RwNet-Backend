import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { Logger } from '../../../core/logger.js';
import {
  normalizeCekmutasi,
  normalizeMidtrans,
  normalizeMoota,
  type CekmutasiPayload,
  type MidtransPayload,
  type MootaEntry,
  type MootaWebhookPayload,
} from '../providers/normalizers.js';
import type { PaymentService } from '../services/PaymentService.js';
import type { PaymentWebhookService, WebhookResult } from '../services/PaymentWebhookService.js';

export interface PaymentWebhookConfig {
  readonly midtransServerKey?: string | undefined;
  readonly mootaWebhookToken?: string | undefined;
  readonly cekmutasiWebhookSecret?: string | undefined;
}

export interface PaymentWebhookControllerDeps {
  readonly service: PaymentWebhookService;
  readonly paymentService?: PaymentService | undefined;
  readonly config: PaymentWebhookConfig;
  readonly logger: Logger;
}

function serializeResult(result: WebhookResult): Record<string, unknown> {
  return {
    status: result.status,
    paymentId: result.paymentId?.toString() ?? null,
    invoiceId: result.invoiceId?.toString() ?? null,
    invoiceStatus: result.invoiceStatus,
    customerId: result.customerId?.toString() ?? null,
    renewalApplied: result.renewalApplied,
    unisolated: result.unisolated,
    commissionInvoiceId: result.commissionInvoiceId?.toString() ?? null,
    remainingAmountIdr: result.remainingAmountIdr.toString(),
    overpaidAmountIdr: result.overpaidAmountIdr.toString(),
    queuedActions: result.queuedActions,
  };
}

export class PaymentWebhookController {
  constructor(private readonly deps: PaymentWebhookControllerDeps) {}

  midtrans = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as MidtransPayload;
    const serverKey = this.deps.config.midtransServerKey ?? process.env['MIDTRANS_SERVER_KEY'] ?? '';

    if (!body.order_id || !body.status_code || !body.gross_amount) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 400, 'Payload Midtrans tidak lengkap');
    }

    const normalized = normalizeMidtrans(body, serverKey);
    if (!normalized) {
      reply.code(200).send({ status: 'ignored', reason: 'not_settlement' });
      return;
    }

    const result = await this.deps.service.handle(normalized);
    reply.code(200).send({
      status: 'ok',
      paymentResult: result.status,
      data: serializeResult(result),
    });
  };

  moota = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const raw = request.body;
    const expectedToken = this.deps.config.mootaWebhookToken ?? process.env['MOOTA_WEBHOOK_TOKEN'] ?? '';
    const tokenHeader = (request.headers['signature'] || request.headers['x-moota-token']) as
      | string
      | undefined;

    let entries: MootaEntry[] = [];
    if (Array.isArray(raw)) {
      entries = raw as MootaEntry[];
    } else if (raw && typeof raw === 'object' && Array.isArray((raw as MootaWebhookPayload).data)) {
      entries = (raw as MootaWebhookPayload).data ?? [];
    } else if (raw && typeof raw === 'object') {
      entries = [raw as MootaEntry];
    }

    if (entries.length === 0) {
      reply.code(200).send({ status: 'ignored', reason: 'empty_entries' });
      return;
    }

    const results: Array<Record<string, unknown>> = [];
    for (const entry of entries) {
      const normalized = normalizeMoota(entry, expectedToken, tokenHeader);
      if (normalized) {
        const res = await this.deps.service.handle(normalized);
        results.push(serializeResult(res));
      }
    }

    reply.code(200).send({
      status: 'ok',
      processed: results.length,
      results,
    });
  };

  cekmutasi = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const body = (request.body ?? {}) as CekmutasiPayload;
    const expectedSecret =
      this.deps.config.cekmutasiWebhookSecret ?? process.env['CEKMUTASI_WEBHOOK_SECRET'] ?? '';
    const signatureReceived = (request.headers['api-signature'] || '') as string;

    const normalized = normalizeCekmutasi(body, signatureReceived, expectedSecret);
    if (!normalized) {
      reply.code(200).send({ status: 'ignored', reason: 'not_credit_report' });
      return;
    }

    const result = await this.deps.service.handle(normalized);
    reply.code(200).send({
      status: 'ok',
      paymentResult: result.status,
      data: serializeResult(result),
    });
  };

  list = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!this.deps.paymentService) {
      throw new AppError(ERROR_CODES.SERVICE_UNAVAILABLE, 503, 'Layanan pembayaran belum aktif');
    }
    const query = request.query as {
      provider?: string;
      status?: string;
      search?: string;
      limit?: string;
      offset?: string;
    };
    const limit = query.limit ? Number(query.limit) : 20;
    const offset = query.offset ? Number(query.offset) : 0;

    const result = await this.deps.paymentService.listPayments({
      provider: query.provider,
      status: query.status,
      search: query.search,
      limit,
      offset,
    });
    reply.code(200).send(result);
  };

  recordManual = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!this.deps.paymentService) {
      throw new AppError(ERROR_CODES.SERVICE_UNAVAILABLE, 503, 'Layanan pembayaran belum aktif');
    }
    const body = (request.body ?? {}) as {
      invoiceNumber?: string;
      amountIdr?: string | number;
      provider?: 'manual_cash' | 'manual_bank';
      senderBank?: string;
      senderName?: string;
      externalRef?: string;
    };

    if (!body.invoiceNumber || body.amountIdr === undefined || body.amountIdr === null) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Field invoiceNumber dan amountIdr wajib diisi',
      );
    }

    const amountStr = String(body.amountIdr).trim();
    if (!/^\d+$/.test(amountStr)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Nominal amountIdr harus bilangan bulat positif',
      );
    }

    const result = await this.deps.paymentService.recordManualPayment({
      invoiceNumber: body.invoiceNumber,
      amountIdr: BigInt(amountStr),
      provider: body.provider,
      senderBank: body.senderBank,
      senderName: body.senderName,
      externalRef: body.externalRef,
    });

    reply.code(201).send({ data: serializeResult(result) });
  };
}
