import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import { AppError } from '../../src/core/errors/AppError.js';
import { ERROR_CODES } from '../../src/core/errors/errorCodes.js';
import { createLogger } from '../../src/core/logger.js';
import type { Connectable, ReleasableClient } from '../../src/core/database/transaction.js';
import {
  normalizeCekmutasi,
  normalizeMidtrans,
  normalizeMoota,
  verifyMidtransSignature,
} from '../../src/modules/payments/providers/normalizers.js';
import {
  PaymentWebhookService,
  type InvoiceLockRow,
  type NormalizedPayment,
} from '../../src/modules/payments/services/PaymentWebhookService.js';

interface RecordedQuery {
  readonly sql: string;
  readonly values: readonly unknown[];
}

function makeFakeWebhookPool(options?: {
  existingPayment?: { id: bigint; invoice_id: bigint | null } | null;
  invoice?: InvoiceLockRow | null;
  reconciledInvoiceId?: bigint | null;
  unisolated?: boolean;
  recipient?: {
    agent_id: bigint;
    agent_kode: string;
    commission_onetime_idr: bigint;
    commission_recurring_idr: bigint;
    commission_hold_days: number;
  } | null;
  walletMissing?: boolean;
}) {
  const queries: RecordedQuery[] = [];
  let released = false;

  const defaultInvoice: InvoiceLockRow = {
    id: 101n,
    customer_id: 201n,
    customer_code: 'CUST001',
    customer_name_snapshot: 'Budi Santoso',
    invoice_number: 'INV-202611-0001',
    invoice_type: 'monthly',
    payment_method: 'bank_transfer',
    total_idr: 300000n,
    paid_amount_idr: 0n,
    unique_code: 123,
    unique_code_active: true,
    is_renewal: true,
    renewal_applied: false,
    due_date: '2026-11-20',
    isolate_status: 'pppoe_profile',
    plan_id: 10n,
  };

  const inv = options?.invoice === undefined ? defaultInvoice : options.invoice;

  const pool: Connectable<ReleasableClient> = {
    async connect(): Promise<ReleasableClient> {
      return {
        async query<R extends object = Record<string, unknown>>(
          text: string,
          values: readonly unknown[] = [],
        ): Promise<{ rows: R[]; rowCount: number | null }> {
          queries.push({ sql: text.trim(), values });

          if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
            return { rows: [], rowCount: 0 };
          }
          if (text.includes('FROM payments') && text.includes('provider_transaction_id')) {
            const ex = options?.existingPayment ?? null;
            return { rows: (ex ? [ex] : []) as unknown as R[], rowCount: ex ? 1 : 0 };
          }
          if (text.includes('FOR UPDATE OF i, c')) {
            return { rows: (inv ? [inv] : []) as unknown as R[], rowCount: inv ? 1 : 0 };
          }
          if (text.includes('FROM invoices') && text.includes('BETWEEN $1::bigint - $2::bigint')) {
            const recId = options?.reconciledInvoiceId ?? null;
            return {
              rows: (recId ? [{ id: recId, customer_id: 201n }] : []) as unknown as R[],
              rowCount: recId ? 1 : 0,
            };
          }
          if (text.includes('INSERT INTO payments')) {
            return { rows: [{ id: 501n }] as unknown as R[], rowCount: 1 };
          }
          if (text.includes('UPDATE invoices') && text.includes('SET invoice_status')) {
            return { rows: [], rowCount: 1 };
          }
          if (text.includes('UPDATE customers') && text.includes('subscription_end_date')) {
            return {
              rows: [{ subscription_end_date: '2026-12-31' }] as unknown as R[],
              rowCount: 1,
            };
          }
          if (text.includes('UPDATE customers') && text.includes("isolate_status       = 'normal'")) {
            const hit = options?.unisolated ?? true;
            return { rows: (hit ? [{ id: 201n }] : []) as unknown as R[], rowCount: hit ? 1 : 0 };
          }
          if (text.includes('UPDATE isolation_suspensions')) {
            return { rows: [], rowCount: 1 };
          }
          if (text.includes('FROM customers c') && text.includes('LEFT JOIN agents a')) {
            const rec = options?.recipient ?? null;
            return { rows: (rec ? [rec] : []) as unknown as R[], rowCount: rec ? 1 : 0 };
          }
          if (text.includes('INSERT INTO commission_logs')) {
            return { rows: [{ id: 701n }] as unknown as R[], rowCount: 1 };
          }
          if (text.includes('FROM agent_wallets') && text.includes('FOR UPDATE')) {
            if (options?.walletMissing) {
              return { rows: [], rowCount: 0 };
            }
            return {
              rows: [
                { id: 801n, available_balance_idr: 50000n, held_balance_idr: 10000n },
              ] as unknown as R[],
              rowCount: 1,
            };
          }
          if (text.includes('INSERT INTO wallet_transactions')) {
            return { rows: [{ id: 901n }] as unknown as R[], rowCount: 1 };
          }
          if (text.includes('INSERT INTO invoices') && text.includes("'commission'")) {
            return { rows: [{ id: 1001n }] as unknown as R[], rowCount: 1 };
          }
          return { rows: [], rowCount: 1 };
        },
        release(): void {
          released = true;
        },
      };
    },
  };

  return { pool, queries, isReleased: () => released };
}

function makeSamplePayment(overrides?: Partial<NormalizedPayment>): NormalizedPayment {
  return {
    provider: 'moota',
    providerTransactionId: 'MT-999111',
    senderBankRef: 'MT-999111',
    channelCode: 'bca',
    amountIdr: 300123n,
    adminFeeIdr: 0n,
    uniqueCode: 123,
    senderBank: 'BCA',
    senderName: 'Budi Santoso',
    invoiceNumberHint: 'INV-202611-0001',
    rawPayloadJson: { mutation_id: 'MT-999111' },
    signatureValid: true,
    receivedAt: new Date('2026-11-11T02:00:00Z'),
    ...overrides,
  };
}

describe('Payment provider normalizers & signature verifiers', () => {
  it('Midtrans: verifikasi SHA-512 signature valid & invalid', () => {
    const orderId = 'INV-202611-0001';
    const statusCode = '200';
    const grossAmount = '333000.00';
    const serverKey = 'SB-Mid-server-secret123';
    const validSig = createHash('sha512')
      .update(`${orderId}${statusCode}${grossAmount}${serverKey}`)
      .digest('hex');

    assert.equal(verifyMidtransSignature(orderId, statusCode, grossAmount, serverKey, validSig), true);
    assert.equal(verifyMidtransSignature(orderId, statusCode, grossAmount, serverKey, 'deadbeef'), false);

    const normalized = normalizeMidtrans(
      {
        order_id: orderId,
        transaction_id: 'mid-tx-1',
        transaction_status: 'settlement',
        status_code: statusCode,
        gross_amount: grossAmount,
        signature_key: validSig,
        payment_type: 'bank_transfer',
        va_numbers: [{ bank: 'bca', va_number: '123456' }],
      },
      serverKey,
    );
    assert.ok(normalized);
    assert.equal(normalized.signatureValid, true);
    assert.equal(normalized.amountIdr, 333000n);
    assert.equal(normalized.invoiceNumberHint, 'INV-202611-0001');
  });

  it('Moota & Cekmutasi: ekstraksi kode unik 3 digit & nomor invoice', () => {
    const moota = normalizeMoota(
      {
        mutation_id: 'moota-77',
        amount: 333456,
        type: 'CR',
        bank_type: 'bri',
        description: 'Bayar internet INV-202611-0099 a.n Andi',
      },
      'secret-token-moota',
      'secret-token-moota',
    );
    assert.ok(moota);
    assert.equal(moota.signatureValid, true);
    assert.equal(moota.uniqueCode, 456);
    assert.equal(moota.invoiceNumberHint, 'INV-202611-0099');

    const cek = normalizeCekmutasi(
      {
        action: 'payment_report',
        data: {
          id: 8812,
          type: 'credit',
          amount: '150234',
          service_name: 'mandiri',
          description: 'TRF INV-202611-0077',
        },
      },
      'sig-wrong',
      'sig-expected',
    );
    assert.ok(cek);
    assert.equal(cek.signatureValid, false);
    assert.equal(cek.uniqueCode, 234);
  });
});

describe('PaymentWebhookService (unit dengan fake TxClient)', () => {
  const logger = createLogger({ level: 'fatal', sink: () => undefined });

  it('signature invalid -> melempar 401 E_PAYMENT_INVALID_SIGNATURE tanpa menyentuh DB', async () => {
    const { pool, queries } = makeFakeWebhookPool();
    const service = new PaymentWebhookService({ pool, logger });

    await assert.rejects(
      service.handle(makeSamplePayment({ signatureValid: false })),
      (err: unknown) =>
        err instanceof AppError &&
        err.code === ERROR_CODES.INVALID_SIGNATURE &&
        err.httpStatus === 401,
    );
    assert.equal(queries.length, 0, 'tidak boleh membuka transaksi bila signature palsu');
  });

  it('webhook duplikat -> idempotent DUPLICATE tanpa insert ulang', async () => {
    const { pool, queries } = makeFakeWebhookPool({
      existingPayment: { id: 777n, invoice_id: 101n },
    });
    const service = new PaymentWebhookService({ pool, logger });

    const res = await service.handle(makeSamplePayment());
    assert.equal(res.status, 'DUPLICATE');
    assert.equal(res.paymentId, 777n);
    assert.ok(!queries.some((q) => q.sql.includes('INSERT INTO payments')));
  });

  it('nominal kurang -> status invoice partial, tidak renew & tidak buka isolir', async () => {
    const { pool } = makeFakeWebhookPool();
    const service = new PaymentWebhookService({ pool, logger });

    const res = await service.handle(makeSamplePayment({ amountIdr: 150000n, uniqueCode: null }));
    assert.equal(res.status, 'APPLIED');
    assert.equal(res.invoiceStatus, 'partial');
    assert.equal(res.remainingAmountIdr, 150000n);
    assert.equal(res.renewalApplied, false);
    assert.equal(res.unisolated, false);
    assert.deepEqual(res.queuedActions, []);
  });

  it('nominal pas (+ unique_code) -> paid, renew, un-isolate, komisi + invoice komisi pass-2, outbox', async () => {
    const { pool, queries } = makeFakeWebhookPool({
      recipient: {
        agent_id: 301n,
        agent_kode: 'AGT01',
        commission_onetime_idr: 100000n,
        commission_recurring_idr: 15000n,
        commission_hold_days: 7,
      },
    });
    const service = new PaymentWebhookService({ pool, logger });

    const res = await service.handle(makeSamplePayment({ amountIdr: 300123n, uniqueCode: 123 }));
    assert.equal(res.status, 'APPLIED');
    assert.equal(res.invoiceStatus, 'paid');
    assert.equal(res.renewalApplied, true);
    assert.equal(res.unisolated, true);
    assert.equal(res.commissionInvoiceId, 1001n);
    assert.equal(res.overpaidAmountIdr, 0n);
    assert.deepEqual(res.queuedActions, ['network.unisolate', 'notif.invoice_paid']);
    assert.ok(queries.some((q) => q.sql.includes("'commission'")));
  });

  it('nominal lebih -> status invoice overpaid & mencatat kelebihan bayar', async () => {
    const { pool } = makeFakeWebhookPool();
    const service = new PaymentWebhookService({ pool, logger });

    const res = await service.handle(makeSamplePayment({ amountIdr: 350123n, uniqueCode: 123 }));
    assert.equal(res.status, 'APPLIED');
    assert.equal(res.invoiceStatus, 'overpaid');
    assert.equal(res.overpaidAmountIdr, 50000n);
    assert.equal(res.renewalApplied, true);
  });

  it('ROLLBACK bersih bila terjadi kegagalan di tengah transaksi (misal wallet agen belum ada)', async () => {
    const { pool, queries, isReleased } = makeFakeWebhookPool({
      recipient: {
        agent_id: 301n,
        agent_kode: 'AGT01',
        commission_onetime_idr: 100000n,
        commission_recurring_idr: 15000n,
        commission_hold_days: 7,
      },
      walletMissing: true,
    });
    const service = new PaymentWebhookService({ pool, logger });

    await assert.rejects(
      service.handle(makeSamplePayment()),
      (err: unknown) => err instanceof AppError && err.code === ERROR_CODES.WALLET_NOT_FOUND,
    );
    assert.ok(queries.some((q) => q.sql === 'ROLLBACK'), 'harus mengeksekusi ROLLBACK');
    assert.ok(!queries.some((q) => q.sql === 'COMMIT'), 'tidak boleh COMMIT');
    assert.equal(isReleased(), true, 'client harus di-release');
  });
});
