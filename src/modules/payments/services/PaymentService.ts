/**
 * PaymentService — Layanan pembacaan pembayaran & pencatatan pembayaran manual
 * oleh staf kasir/admin (memanfaatkan alur transaksi atomik PaymentWebhookService).
 */
import { randomBytes } from 'node:crypto';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { TxClient } from '../../../core/database/transaction.js';
import { PaymentDao, type PaymentSummaryRow } from '../dao/PaymentDao.js';
import type { PaymentWebhookService, WebhookResult } from './PaymentWebhookService.js';

export interface PaymentSummaryDto {
  readonly id: string;
  readonly paymentReference: string;
  readonly invoiceId: string | null;
  readonly invoiceNumber: string | null;
  readonly customerId: string | null;
  readonly customerCode: string | null;
  readonly customerName: string | null;
  readonly provider: string;
  readonly paymentMethod: string;
  readonly providerTransactionId: string | null;
  readonly amountIdr: string;
  readonly adminFeeIdr: string;
  readonly uniqueCode: number | null;
  readonly senderBank: string | null;
  readonly senderName: string | null;
  readonly senderBankRef: string | null;
  readonly paymentStatus: string;
  readonly signatureValid: boolean;
  readonly receivedAt: string;
  readonly settledAt: string | null;
  readonly reconciledAt: string | null;
}

export interface RecordManualPaymentInput {
  readonly invoiceNumber: string;
  readonly amountIdr: bigint;
  readonly provider?: 'manual_cash' | 'manual_bank' | undefined;
  readonly senderBank?: string | undefined;
  readonly senderName?: string | undefined;
  readonly externalRef?: string | undefined;
}

function toDto(r: PaymentSummaryRow): PaymentSummaryDto {
  return {
    id: r.id.toString(),
    paymentReference: r.payment_reference,
    invoiceId: r.invoice_id !== null ? r.invoice_id.toString() : null,
    invoiceNumber: r.invoice_number,
    customerId: r.customer_id !== null ? r.customer_id.toString() : null,
    customerCode: r.customer_code,
    customerName: r.customer_name,
    provider: r.provider,
    paymentMethod: r.payment_method,
    providerTransactionId: r.provider_transaction_id,
    amountIdr: r.amount_idr.toString(),
    adminFeeIdr: r.admin_fee_idr.toString(),
    uniqueCode: r.unique_code,
    senderBank: r.sender_bank,
    senderName: r.sender_name,
    senderBankRef: r.sender_bank_ref,
    paymentStatus: r.payment_status,
    signatureValid: r.signature_valid,
    receivedAt: r.received_at,
    settledAt: r.settled_at,
    reconciledAt: r.reconciled_at,
  };
}

export class PaymentService {
  constructor(
    private readonly db: TxClient,
    private readonly webhookService: PaymentWebhookService,
  ) {}

  async listPayments(filter: {
    provider?: string | undefined;
    status?: string | undefined;
    search?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  }): Promise<{ data: PaymentSummaryDto[]; total: number; limit: number; offset: number }> {
    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 100);
    const offset = Math.max(filter.offset ?? 0, 0);
    const dao = new PaymentDao(this.db);
    const { rows, total } = await dao.list({
      provider: filter.provider,
      status: filter.status,
      search: filter.search,
      limit,
      offset,
    });
    return { data: rows.map(toDto), total, limit, offset };
  }

  async recordManualPayment(input: RecordManualPaymentInput): Promise<WebhookResult> {
    const invoiceNumber = input.invoiceNumber.trim().toUpperCase();
    if (!/^INV-[A-Z0-9-]{6,28}$/.test(invoiceNumber)) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Format nomor invoice tidak valid');
    }
    if (input.amountIdr <= 0n) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Nominal pembayaran harus > 0');
    }

    const provider = input.provider ?? 'manual_cash';
    if (provider !== 'manual_cash' && provider !== 'manual_bank') {
      throw new AppError(
        ERROR_CODES.VALIDATION_FAILED,
        422,
        'Provider manual harus manual_cash atau manual_bank',
      );
    }

    const txnId =
      input.externalRef && input.externalRef.trim() !== ''
        ? input.externalRef.trim()
        : `MNL-${Date.now()}-${randomBytes(3).toString('hex').toUpperCase()}`;

    return this.webhookService.handle({
      provider,
      providerTransactionId: txnId,
      senderBankRef: provider === 'manual_bank' ? txnId : null,
      channelCode: provider === 'manual_cash' ? 'cash' : 'bank_transfer',
      amountIdr: input.amountIdr,
      adminFeeIdr: 0n,
      uniqueCode: null,
      senderBank: input.senderBank?.trim() || (provider === 'manual_cash' ? 'CASH' : 'BANK'),
      senderName: input.senderName?.trim() || null,
      invoiceNumberHint: invoiceNumber,
      rawPayloadJson: {
        source: 'staff_dashboard',
        invoiceNumber,
        amountIdr: input.amountIdr.toString(),
      },
      signatureValid: true,
      receivedAt: new Date(),
    });
  }
}
