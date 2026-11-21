import type { Logger } from '../../../core/logger.js';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import {
  withTransaction,
  type Connectable,
  type ReleasableClient,
} from '../../../core/database/transaction.js';
import {
  PaymentWebhookDao,
  type AppliedInvoiceStatus,
  type CommissionInsert,
  type CommissionInvoiceInsert,
  type InsertPaymentInput,
  type InvoiceLockRow,
  type WalletCreditInput,
} from '../dao/PaymentWebhookDao.js';

export {
  PaymentWebhookDao,
  type AppliedInvoiceStatus,
  type CommissionInsert,
  type CommissionInvoiceInsert,
  type InsertPaymentInput,
  type InvoiceLockRow,
  type WalletCreditInput,
};

export type PaymentProvider =
  | 'midtrans'
  | 'moota'
  | 'cekmutasi'
  | 'manual_cash'
  | 'manual_bank';

export interface NormalizedPayment {
  provider: PaymentProvider;
  providerTransactionId: string;
  senderBankRef: string | null;
  channelCode: string;
  amountIdr: bigint;
  adminFeeIdr: bigint;
  uniqueCode: number | null;
  senderBank: string | null;
  senderName: string | null;
  invoiceNumberHint: string | null;
  rawPayloadJson: Record<string, unknown>;
  signatureValid: boolean;
  receivedAt: Date;
}

export type WebhookResultStatus = 'APPLIED' | 'DUPLICATE' | 'SETTLED_UNALLOCATED';

export interface WebhookResult {
  status: WebhookResultStatus;
  paymentId: bigint | null;
  invoiceId: bigint | null;
  invoiceStatus: AppliedInvoiceStatus | null;
  customerId: bigint | null;
  renewalApplied: boolean;
  unisolated: boolean;
  commissionInvoiceId: bigint | null;
  remainingAmountIdr: bigint;
  overpaidAmountIdr: bigint;
  queuedActions: Array<'network.unisolate' | 'notif.invoice_paid'>;
}

export interface OutboxTx {
  enqueue(input: {
    aggregateType: string;
    aggregateId: bigint;
    eventType: string;
    queueName: string;
    dedupeKey: string | null;
    payload: Record<string, unknown>;
  }): Promise<void>;
}

export interface PaymentWebhookDeps {
  pool: Connectable<ReleasableClient>;
  logger: Logger;
  outbox?: OutboxTx;
  now?: () => Date;
}

const AMOUNT_TOLERANCE_IDR = 2n;
const COMMISSIONABLE_INVOICE_TYPES = new Set(['monthly', 'installation', 'prorate', 'topup']);
const DEFAULT_HOLD_DAYS = 7;

export class PaymentWebhookService {
  constructor(private readonly deps: PaymentWebhookDeps) {}

  async handle(raw: NormalizedPayment): Promise<WebhookResult> {
    if (!raw.signatureValid) {
      throw new AppError(ERROR_CODES.INVALID_SIGNATURE, 401, 'Signature webhook tidak valid');
    }
    if (raw.amountIdr <= 0n) {
      throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Nominal pembayaran harus > 0');
    }

    const result = await withTransaction(this.deps.pool, async (client) => {
      const dao = new PaymentWebhookDao(client);

      // --- 1. Idempotensi (di dalam transaksi) ----------------------------
      const existing = await dao.findExistingPayment(
        raw.provider,
        raw.providerTransactionId,
        raw.senderBankRef,
      );
      if (existing) {
        this.deps.logger.info({
          msg: 'payment_webhook_duplicate',
          provider: raw.provider,
          provider_txn: raw.providerTransactionId,
          payment_id: existing.id.toString(),
        });
        return this.duplicateResult(existing);
      }

      // --- 2. Resolusi & kunci invoice + customer (FOR UPDATE) ------------
      let invoice = await dao.lockInvoice(raw.invoiceNumberHint, raw.uniqueCode);

      if (!invoice && raw.provider !== 'midtrans') {
        const byAmount = await dao.reconcileByAmount(raw.amountIdr, AMOUNT_TOLERANCE_IDR);
        if (byAmount) {
          invoice = await dao.lockInvoiceById(byAmount.id);
        }
      }

      if (!invoice) {
        const paymentId = await dao.insertPayment({
          ...this.basePaymentInput(raw),
          invoiceId: null,
          customerId: null,
          channelId: null,
          externalRef: raw.invoiceNumberHint,
        });
        this.deps.logger.warn({
          msg: 'payment_unallocated',
          provider: raw.provider,
          payment_id: paymentId.toString(),
          amount: raw.amountIdr.toString(),
        });
        return {
          status: 'SETTLED_UNALLOCATED' as const,
          paymentId,
          invoiceId: null,
          invoiceStatus: null,
          customerId: null,
          renewalApplied: false,
          unisolated: false,
          commissionInvoiceId: null,
          remainingAmountIdr: raw.amountIdr,
          overpaidAmountIdr: 0n,
          queuedActions: [],
        };
      }

      // --- 3. Catat pembayaran + tentukan status invoice ------------------
      const expected = this.expectedAmount(invoice, raw);
      const paymentContribution = this.contributionTowardExpected(invoice, raw);
      const newPaidAmount = invoice.paid_amount_idr + paymentContribution;

      const paymentId = await dao.insertPayment({
        ...this.basePaymentInput(raw),
        invoiceId: invoice.id,
        customerId: invoice.customer_id,
        channelId: null,
        externalRef: invoice.invoice_number,
      });

      const targetStatus = this.resolveInvoiceStatus(invoice.total_idr, newPaidAmount);
      const shouldRenew =
        (targetStatus === 'paid' || targetStatus === 'overpaid') &&
        !invoice.renewal_applied &&
        (invoice.is_renewal || invoice.invoice_type === 'monthly');

      const invoiceStatus = await dao.applyPaidAmount(
        invoice.id,
        newPaidAmount,
        targetStatus,
        raw.receivedAt,
        shouldRenew,
      );

      if (invoiceStatus === 'partial') {
        const remaining = invoice.total_idr > newPaidAmount ? invoice.total_idr - newPaidAmount : 0n;
        this.deps.logger.info({
          msg: 'payment_partial',
          invoice_id: invoice.id.toString(),
          remaining: remaining.toString(),
        });
        return {
          status: 'APPLIED' as const,
          paymentId,
          invoiceId: invoice.id,
          invoiceStatus,
          customerId: invoice.customer_id,
          renewalApplied: false,
          unisolated: false,
          commissionInvoiceId: null,
          remainingAmountIdr: remaining,
          overpaidAmountIdr: 0n,
          queuedActions: [],
        };
      }

      const overpaidAmountIdr =
        invoiceStatus === 'overpaid' && newPaidAmount > invoice.total_idr
          ? newPaidAmount - invoice.total_idr
          : 0n;

      // --- 4. Efek lunas/overpaid: perpanjangan +1 bulan + buka isolir -----
      let renewalApplied = false;
      let newSubscriptionEndDate: string | null = null;
      if (shouldRenew) {
        const extended = await dao.extendSubscription(invoice.customer_id, 1);
        renewalApplied = extended !== null;
        newSubscriptionEndDate = extended?.subscription_end_date ?? null;
      }

      const unisolated = await dao.clearIsolation(invoice.customer_id, raw.receivedAt);

      // --- 5. Komisi (one-time / recurring) + invoice komisi pass-2 -------
      let commissionInvoiceId: bigint | null = null;
      if (COMMISSIONABLE_INVOICE_TYPES.has(invoice.invoice_type)) {
        commissionInvoiceId = await this.distributeCommission(dao, invoice, raw.receivedAt);
      }

      // --- 6. Outbox ------------------------------------------------------
      const queuedActions = await this.enqueueEffects(
        dao,
        invoice,
        paymentId,
        unisolated,
        renewalApplied,
        newSubscriptionEndDate,
        newPaidAmount > expected ? expected : newPaidAmount,
        raw.receivedAt,
      );

      return {
        status: 'APPLIED' as const,
        paymentId,
        invoiceId: invoice.id,
        invoiceStatus,
        customerId: invoice.customer_id,
        renewalApplied,
        unisolated,
        commissionInvoiceId,
        remainingAmountIdr: 0n,
        overpaidAmountIdr,
        queuedActions,
      };
    });

    this.deps.logger.info({
      msg: 'payment_webhook_processed',
      status: result.status,
      payment_id: result.paymentId?.toString() ?? null,
      invoice_id: result.invoiceId?.toString() ?? null,
      invoice_status: result.invoiceStatus,
      queued: result.queuedActions,
    });
    return result;
  }

  private basePaymentInput(
    raw: NormalizedPayment,
  ): Omit<InsertPaymentInput, 'invoiceId' | 'customerId' | 'channelId' | 'externalRef'> {
    return {
      paymentReference: this.buildReference(raw.provider, raw.providerTransactionId),
      provider: raw.provider,
      paymentMethod: this.methodForProvider(raw.provider, raw.channelCode),
      providerTransactionId: raw.providerTransactionId,
      amountIdr: raw.amountIdr,
      adminFeeIdr: raw.adminFeeIdr,
      uniqueCode: raw.uniqueCode,
      senderBank: raw.senderBank,
      senderName: raw.senderName,
      senderBankRef: raw.senderBankRef,
      rawPayloadJson: raw.rawPayloadJson,
      signatureValid: raw.signatureValid,
      receivedAt: raw.receivedAt,
    };
  }

  private expectedAmount(invoice: InvoiceLockRow, raw: NormalizedPayment): bigint {
    const needsUniqueCode = invoice.payment_method === 'bank_transfer' && invoice.unique_code_active;
    const code = needsUniqueCode ? BigInt(invoice.unique_code ?? raw.uniqueCode ?? 0) : 0n;
    return invoice.total_idr + code;
  }

  private contributionTowardExpected(invoice: InvoiceLockRow, raw: NormalizedPayment): bigint {
    const expected = this.expectedAmount(invoice, raw);
    const code = expected - invoice.total_idr;
    const candidateTotal = invoice.paid_amount_idr + raw.amountIdr;

    if (code > 0n && this.amountMatches(expected, candidateTotal)) {
      const remainingPrincipal = invoice.total_idr - invoice.paid_amount_idr;
      return remainingPrincipal > 0n ? remainingPrincipal : 0n;
    }
    if (code > 0n && candidateTotal > expected + AMOUNT_TOLERANCE_IDR) {
      return raw.amountIdr - code;
    }
    return raw.amountIdr;
  }

  private resolveInvoiceStatus(totalIdr: bigint, paidAmountIdr: bigint): AppliedInvoiceStatus {
    if (this.amountMatches(totalIdr, paidAmountIdr)) {
      return 'paid';
    }
    if (paidAmountIdr < totalIdr) {
      return 'partial';
    }
    return 'overpaid';
  }

  private amountMatches(expected: bigint, amount: bigint): boolean {
    const diff = amount > expected ? amount - expected : expected - amount;
    return diff <= AMOUNT_TOLERANCE_IDR;
  }

  private methodForProvider(provider: PaymentProvider, channelCode: string): string {
    switch (provider) {
      case 'midtrans':
        if (channelCode === 'qris') return 'qris';
        if (channelCode === 'gopay' || channelCode === 'shopeepay') return 'ewallet';
        return 'va_midtrans';
      case 'moota':
      case 'cekmutasi':
      case 'manual_bank':
        return 'bank_transfer';
      case 'manual_cash':
        return 'cash';
      default: {
        const exhaustive: never = provider;
        throw new AppError(ERROR_CODES.UNSUPPORTED_PROVIDER, 400, `Provider ${String(exhaustive)}`);
      }
    }
  }

  private buildReference(provider: PaymentProvider, providerTxnId: string): string {
    return `PAY-${provider.toUpperCase()}-${providerTxnId}`.slice(0, 64);
  }

  private duplicateResult(existing: { id: bigint; invoice_id: bigint | null }): WebhookResult {
    return {
      status: 'DUPLICATE',
      paymentId: existing.id,
      invoiceId: existing.invoice_id,
      invoiceStatus: null,
      customerId: null,
      renewalApplied: false,
      unisolated: false,
      commissionInvoiceId: null,
      remainingAmountIdr: 0n,
      overpaidAmountIdr: 0n,
      queuedActions: [],
    };
  }

  private async distributeCommission(
    dao: PaymentWebhookDao,
    invoice: InvoiceLockRow,
    paidAt: Date,
  ): Promise<bigint | null> {
    const commissionType: 'one_time' | 'recurring' =
      invoice.invoice_type === 'installation' ? 'one_time' : 'recurring';
    const commissionPass: 'onetime' | 'recurring' =
      commissionType === 'one_time' ? 'onetime' : 'recurring';

    const row = await dao.getCommissionRecipient(invoice.customer_id);
    if (!row?.agent_id) {
      return null;
    }

    const baseAmountIdr = expectedInvoiceAmount(invoice);
    const amount =
      commissionType === 'one_time'
        ? (row.commission_onetime_idr ?? 0n)
        : (row.commission_recurring_idr ?? 0n);

    if (amount <= 0n) {
      return null;
    }

    const holdDays = row.commission_hold_days ?? DEFAULT_HOLD_DAYS;
    const holdUntil = new Date(paidAt.getTime() + holdDays * 24 * 60 * 60 * 1000);
    const commissionRef = `COM-${invoice.invoice_number}-${commissionType}`.slice(0, 64);

    const commissionLogId = await dao.insertCommission({
      commissionRef,
      beneficiaryType: 'agent',
      agentId: row.agent_id,
      beneficiaryCustomerId: null,
      invoiceId: invoice.id,
      customerId: invoice.customer_id,
      planId: invoice.plan_id,
      commissionType,
      baseAmountIdr,
      ratePercent: null,
      amountIdr: amount,
      holdUntil,
    });

    if (!commissionLogId) {
      return null;
    }

    await dao.creditWalletHeld({
      agentId: row.agent_id,
      amountIdr: amount,
      commissionLogId,
      commissionType,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoice_number,
      referenceNo: `WTX-${commissionRef}`,
      occurredAt: paidAt,
    });

    const commInvoiceNumber = buildCommissionInvoiceNumber(invoice.id, commissionPass);
    const commissionInvoiceId = await dao.insertCommissionInvoice({
      invoiceNumber: commInvoiceNumber,
      parentInvoiceId: invoice.id,
      customerId: invoice.customer_id,
      customerCode: invoice.customer_code,
      customerNameSnapshot: invoice.customer_name_snapshot,
      planId: invoice.plan_id,
      commissionPass,
      amountIdr: amount,
      paidAt,
      notes: `Invoice komisi ${commissionType} agen ${row.agent_kode ?? row.agent_id.toString()} atas ${invoice.invoice_number}`,
    });

    return commissionInvoiceId ?? commissionLogId;
  }

  private async enqueueEffects(
    dao: PaymentWebhookDao,
    invoice: InvoiceLockRow,
    paymentId: bigint,
    unisolated: boolean,
    renewalApplied: boolean,
    newSubscriptionEndDate: string | null,
    appliedIdr: bigint,
    paidAt: Date,
  ): Promise<WebhookResult['queuedActions']> {
    const queued: WebhookResult['queuedActions'] = [];

    if (unisolated) {
      const payload = {
        customerId: invoice.customer_id.toString(),
        invoiceId: invoice.id.toString(),
        paymentId: paymentId.toString(),
        trigger: 'payment_webhook',
        requestedAt: paidAt.toISOString(),
      };
      const dedupeKey = `unisolate:${invoice.customer_id}:${invoice.invoice_number}`;
      await dao.insertOutboxEvent({
        aggregateType: 'customer',
        aggregateId: invoice.customer_id,
        eventType: 'network.unisolate.requested',
        queueName: 'network',
        dedupeKey,
        payload,
      });
      if (this.deps.outbox) {
        await this.deps.outbox.enqueue({
          aggregateType: 'customer',
          aggregateId: invoice.customer_id,
          eventType: 'network.unisolate.requested',
          queueName: 'network',
          dedupeKey,
          payload,
        });
      }
      queued.push('network.unisolate');
    }

    const notifPayload = {
      invoiceId: invoice.id.toString(),
      invoiceNumber: invoice.invoice_number,
      customerId: invoice.customer_id.toString(),
      amountIdr: appliedIdr.toString(),
      renewalApplied,
      subscriptionEndDate: newSubscriptionEndDate,
    };
    const notifDedupe = `invoice_paid:${invoice.id}`;
    await dao.insertOutboxEvent({
      aggregateType: 'invoice',
      aggregateId: invoice.id,
      eventType: 'notif.invoice_paid',
      queueName: 'whatsapp',
      dedupeKey: notifDedupe,
      payload: notifPayload,
    });
    if (this.deps.outbox) {
      await this.deps.outbox.enqueue({
        aggregateType: 'invoice',
        aggregateId: invoice.id,
        eventType: 'notif.invoice_paid',
        queueName: 'whatsapp',
        dedupeKey: notifDedupe,
        payload: notifPayload,
      });
    }
    queued.push('notif.invoice_paid');

    return queued;
  }
}

function expectedInvoiceAmount(invoice: InvoiceLockRow): bigint {
  return invoice.total_idr;
}

function buildCommissionInvoiceNumber(parentInvoiceId: bigint, pass: 'onetime' | 'recurring'): string {
  const tag = pass === 'onetime' ? 'OT' : 'RC';
  const padded = parentInvoiceId.toString().padStart(6, '0');
  return `INV-COM-${tag}-${padded}`.slice(0, 32);
}