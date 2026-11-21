import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import type { TxClient } from '../../../core/database/transaction.js';

export type AppliedInvoiceStatus = 'paid' | 'partial' | 'overpaid';

export interface InvoiceLockRow {
  id: bigint;
  customer_id: bigint;
  customer_code: string;
  customer_name_snapshot: string;
  invoice_number: string;
  invoice_type: string;
  payment_method: string | null;
  total_idr: bigint;
  paid_amount_idr: bigint;
  unique_code: number | null;
  unique_code_active: boolean;
  is_renewal: boolean;
  renewal_applied: boolean;
  due_date: string;
  isolate_status: string;
  plan_id: bigint | null;
}

export interface InsertPaymentInput {
  paymentReference: string;
  invoiceId: bigint | null;
  customerId: bigint | null;
  channelId: bigint | null;
  provider: string;
  paymentMethod: string;
  providerTransactionId: string;
  externalRef: string | null;
  amountIdr: bigint;
  adminFeeIdr: bigint;
  uniqueCode: number | null;
  senderBank: string | null;
  senderName: string | null;
  senderBankRef: string | null;
  rawPayloadJson: Record<string, unknown>;
  signatureValid: boolean;
  receivedAt: Date;
}

export interface CommissionInsert {
  commissionRef: string;
  beneficiaryType: 'agent' | 'referral_customer';
  agentId: bigint | null;
  beneficiaryCustomerId: bigint | null;
  invoiceId: bigint;
  customerId: bigint;
  planId: bigint | null;
  commissionType: 'one_time' | 'recurring';
  baseAmountIdr: bigint;
  ratePercent: string | null;
  amountIdr: bigint;
  holdUntil: Date;
}

export interface CommissionInvoiceInsert {
  invoiceNumber: string;
  parentInvoiceId: bigint;
  customerId: bigint;
  customerCode: string;
  customerNameSnapshot: string;
  planId: bigint | null;
  commissionPass: 'onetime' | 'recurring';
  amountIdr: bigint;
  paidAt: Date;
  notes: string;
}

export interface WalletCreditInput {
  agentId: bigint;
  amountIdr: bigint;
  commissionLogId: bigint;
  commissionType: 'one_time' | 'recurring';
  invoiceId: bigint;
  invoiceNumber: string;
  referenceNo: string;
  occurredAt: Date;
}

function toBigInt(v: bigint | string | number): bigint {
  return typeof v === 'bigint' ? v : BigInt(v);
}

function normalizeLockRow(row: InvoiceLockRow): InvoiceLockRow {
  return {
    ...row,
    id: toBigInt(row.id),
    customer_id: toBigInt(row.customer_id),
    total_idr: toBigInt(row.total_idr),
    paid_amount_idr: toBigInt(row.paid_amount_idr),
    plan_id: row.plan_id !== null && row.plan_id !== undefined ? toBigInt(row.plan_id) : null,
  };
}

export class PaymentWebhookDao {
  constructor(private readonly db: TxClient) {}

  async lockInvoice(
    invoiceNumber: string | null,
    uniqueCode: number | null,
  ): Promise<InvoiceLockRow | null> {
    if (invoiceNumber === null && uniqueCode === null) return null;
    const sql = `
      SELECT i.id,
             i.customer_id,
             i.customer_code,
             i.customer_name_snapshot,
             i.invoice_number,
             i.invoice_type,
             i.payment_method,
             i.total_idr,
             i.paid_amount_idr,
             i.unique_code,
             i.unique_code_active,
             i.is_renewal,
             i.renewal_applied,
             i.due_date::text AS due_date,
             c.isolate_status,
             c.plan_id
        FROM invoices i
        JOIN customers c ON c.id = i.customer_id
       WHERE ($1::text IS NOT NULL AND i.invoice_number = $1::text)
          OR ($2::smallint IS NOT NULL AND i.unique_code = $2::smallint AND i.unique_code_active)
       ORDER BY (i.invoice_number = $1::text) DESC NULLS LAST
       LIMIT 1
       FOR UPDATE OF i, c
    `;
    const { rows } = await this.db.query<InvoiceLockRow>(sql, [invoiceNumber, uniqueCode]);
    return rows[0] ? normalizeLockRow(rows[0]) : null;
  }

  async lockInvoiceById(invoiceId: bigint): Promise<InvoiceLockRow | null> {
    const { rows } = await this.db.query<InvoiceLockRow>(
      `SELECT i.id,
              i.customer_id,
              i.customer_code,
              i.customer_name_snapshot,
              i.invoice_number,
              i.invoice_type,
              i.payment_method,
              i.total_idr,
              i.paid_amount_idr,
              i.unique_code,
              i.unique_code_active,
              i.is_renewal,
              i.renewal_applied,
              i.due_date::text AS due_date,
              c.isolate_status,
              c.plan_id
         FROM invoices i
         JOIN customers c ON c.id = i.customer_id
        WHERE i.id = $1
        FOR UPDATE OF i, c`,
      [invoiceId],
    );
    return rows[0] ? normalizeLockRow(rows[0]) : null;
  }

  async reconcileByAmount(
    amountIdr: bigint,
    toleranceIdr: bigint,
  ): Promise<{ id: bigint; customer_id: bigint } | null> {
    const sql = `
      SELECT id, customer_id
        FROM invoices
       WHERE invoice_status IN ('issued', 'pending', 'partial')
         AND payment_method = 'bank_transfer'
         AND total_idr + COALESCE(unique_code, 0) BETWEEN $1::bigint - $2::bigint AND $1::bigint + $2::bigint
       ORDER BY abs(total_idr + COALESCE(unique_code, 0) - $1::bigint) ASC,
                due_date ASC
       LIMIT 1
    `;
    const { rows } = await this.db.query<{ id: bigint; customer_id: bigint }>(sql, [
      amountIdr,
      toleranceIdr,
    ]);
    if (!rows[0]) return null;
    return { id: toBigInt(rows[0].id), customer_id: toBigInt(rows[0].customer_id) };
  }

  async findExistingPayment(
    provider: string,
    providerTransactionId: string,
    senderBankRef: string | null,
  ): Promise<{ id: bigint; invoice_id: bigint | null } | null> {
    const sql = `
      SELECT id, invoice_id
        FROM payments
       WHERE (provider = $1::text AND provider_transaction_id = $2::text)
          OR ($3::text IS NOT NULL AND sender_bank_ref = $3::text)
       LIMIT 1
    `;
    const { rows } = await this.db.query<{ id: bigint; invoice_id: bigint | null }>(sql, [
      provider,
      providerTransactionId,
      senderBankRef,
    ]);
    if (!rows[0]) return null;
    return {
      id: toBigInt(rows[0].id),
      invoice_id: rows[0].invoice_id !== null ? toBigInt(rows[0].invoice_id) : null,
    };
  }

  async insertPayment(input: InsertPaymentInput): Promise<bigint> {
    const sql = `
      INSERT INTO payments (
        payment_reference, invoice_id, customer_id, channel_id,
        provider, payment_method, provider_transaction_id, external_ref,
        amount_idr, admin_fee_idr, unique_code,
        sender_bank, sender_name, sender_bank_ref,
        payment_status, raw_payload_json, signature_valid,
        received_at, settled_at, reconciled_at
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7, $8,
        $9, $10, $11,
        $12, $13, $14,
        'settled', $15::jsonb, $16,
        $17, $17, $17
      )
      RETURNING id
    `;
    const { rows } = await this.db.query<{ id: bigint }>(sql, [
      input.paymentReference,
      input.invoiceId,
      input.customerId,
      input.channelId,
      input.provider,
      input.paymentMethod,
      input.providerTransactionId,
      input.externalRef,
      input.amountIdr,
      input.adminFeeIdr,
      input.uniqueCode,
      input.senderBank,
      input.senderName,
      input.senderBankRef,
      JSON.stringify(input.rawPayloadJson),
      input.signatureValid,
      input.receivedAt,
    ]);
    return toBigInt(rows[0]!.id);
  }

  async applyPaidAmount(
    invoiceId: bigint,
    paidAmountIdr: bigint,
    status: AppliedInvoiceStatus,
    paidAt: Date,
    markRenewalApplied: boolean = false,
  ): Promise<AppliedInvoiceStatus> {
    const isSettled = status === 'paid' || status === 'overpaid';
    const sql = `
      UPDATE invoices
         SET invoice_status     = $2::text,
             paid_amount_idr    = $3::bigint,
             paid_at            = CASE WHEN $4::boolean THEN $5::timestamptz ELSE paid_at END,
             unique_code_active = CASE WHEN $4::boolean THEN FALSE ELSE unique_code_active END,
             renewal_applied    = CASE WHEN $4::boolean AND ($6::boolean OR is_renewal)
                                       THEN TRUE ELSE renewal_applied END,
             record_version     = record_version + 1
       WHERE id = $1::bigint
    `;
    await this.db.query(sql, [
      invoiceId,
      status,
      paidAmountIdr,
      isSettled,
      paidAt,
      markRenewalApplied,
    ]);
    return status;
  }

  async extendSubscription(
    customerId: bigint,
    months: number,
  ): Promise<{ subscription_end_date: string } | null> {
    const sql = `
      UPDATE customers
         SET customer_status = 'active',
             subscription_end_date =
               (GREATEST(COALESCE(subscription_end_date, CURRENT_DATE), CURRENT_DATE)
                + ($2::int * INTERVAL '1 month'))::date,
             record_version = record_version + 1
       WHERE id = $1::bigint
      RETURNING subscription_end_date::text AS subscription_end_date
    `;
    const { rows } = await this.db.query<{ subscription_end_date: string }>(sql, [
      customerId,
      months,
    ]);
    return rows[0] ?? null;
  }

  async clearIsolation(customerId: bigint, paidAt: Date): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `UPDATE customers
          SET isolate_status       = 'normal',
              isolated_at          = NULL,
              promise_to_pay_date  = NULL,
              promise_to_pay_until = NULL,
              record_version       = record_version + 1
        WHERE id = $1::bigint
          AND isolate_status <> 'normal'
        RETURNING id`,
      [customerId],
    );

    await this.db.query(
      `UPDATE isolation_suspensions
          SET ended_at   = $2::timestamptz,
              end_reason = CASE WHEN suspension_kind = 'promise_to_pay'
                                THEN 'promise_paid' ELSE 'paid' END
        WHERE customer_id = $1::bigint AND ended_at IS NULL`,
      [customerId, paidAt],
    );
    return (rowCount ?? 0) > 0;
  }

  async insertCommission(input: CommissionInsert): Promise<bigint | null> {
    const sql = `
      INSERT INTO commission_logs (
        commission_ref, beneficiary_type, agent_id, beneficiary_customer_id,
        invoice_id, customer_id, plan_id,
        commission_type, base_amount_idr, rate_percent, amount_idr,
        hold_until, commission_status
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7,
        $8, $9, $10::numeric, $11,
        $12, 'held'
      )
      ON CONFLICT (invoice_id, beneficiary_type,
                   COALESCE(agent_id, beneficiary_customer_id), commission_type)
      DO NOTHING
      RETURNING id
    `;
    const { rows } = await this.db.query<{ id: bigint }>(sql, [
      input.commissionRef,
      input.beneficiaryType,
      input.agentId,
      input.beneficiaryCustomerId,
      input.invoiceId,
      input.customerId,
      input.planId,
      input.commissionType,
      input.baseAmountIdr,
      input.ratePercent,
      input.amountIdr,
      input.holdUntil,
    ]);
    return rows[0] ? toBigInt(rows[0].id) : null;
  }

  async insertCommissionInvoice(input: CommissionInvoiceInsert): Promise<bigint | null> {
    const sql = `
      INSERT INTO invoices (
        invoice_number, customer_id, customer_code, customer_name_snapshot,
        invoice_type, plan_id, issue_date, due_date,
        plan_price_snapshot_idr, subtotal_idr, discount_idr, adjustment_idr,
        ppn_rate_percent, ppn_idr, total_idr, paid_amount_idr,
        payment_method, invoice_status, is_renewal, renewal_applied,
        paid_at, parent_invoice_id, commission_pass, notes
      ) VALUES (
        $1, $2, $3, $4,
        'commission', $5, ($8 AT TIME ZONE 'Asia/Jakarta')::date, ($8 AT TIME ZONE 'Asia/Jakarta')::date,
        0, $6, 0, 0,
        0, 0, $6, $6,
        'agent_wallet', 'paid', FALSE, FALSE,
        $8, $7, $9, $10
      )
      ON CONFLICT (parent_invoice_id) WHERE parent_invoice_id IS NOT NULL
      DO NOTHING
      RETURNING id
    `;
    const { rows } = await this.db.query<{ id: bigint }>(sql, [
      input.invoiceNumber,
      input.customerId,
      input.customerCode,
      input.customerNameSnapshot,
      input.planId,
      input.amountIdr,
      input.parentInvoiceId,
      input.paidAt,
      input.commissionPass,
      input.notes,
    ]);
    return rows[0] ? toBigInt(rows[0].id) : null;
  }

  async creditWalletHeld(input: WalletCreditInput): Promise<void> {
    const locked = await this.db.query<{
      id: bigint;
      available_balance_idr: bigint;
      held_balance_idr: bigint;
    }>(
      `SELECT id, available_balance_idr, held_balance_idr
         FROM agent_wallets
        WHERE agent_id = $1::bigint
        FOR UPDATE`,
      [input.agentId],
    );
    const wallet = locked.rows[0];
    if (!wallet) {
      throw new AppError(ERROR_CODES.WALLET_NOT_FOUND, 422, `Wallet agen ${input.agentId} tidak ada`);
    }

    const walletId = toBigInt(wallet.id);
    const availableBefore = toBigInt(wallet.available_balance_idr);
    const heldBefore = toBigInt(wallet.held_balance_idr);
    const heldAfter = heldBefore + input.amountIdr;

    await this.db.query(
      `UPDATE agent_wallets
          SET held_balance_idr    = $2::bigint,
              lifetime_earned_idr = lifetime_earned_idr + $3::bigint,
              last_activity_at    = $4::timestamptz,
              record_version      = record_version + 1
        WHERE id = $1::bigint`,
      [walletId, heldAfter, input.amountIdr, input.occurredAt],
    );

    const { rows: txn } = await this.db.query<{ id: bigint }>(
      `INSERT INTO wallet_transactions (
         wallet_id, entry_type, balance_effect, amount_idr,
         balance_after_idr, held_after_idr, commission_log_id,
         invoice_id, reference_no, description, occurred_at
       ) VALUES (
         $1, 'commission_earned', 'none', $2,
         $3, $4, $5,
         $6, $7, $8, $9
       )
       RETURNING id`,
      [
        walletId,
        input.amountIdr,
        availableBefore,
        heldAfter,
        input.commissionLogId,
        input.invoiceId,
        input.referenceNo,
        `Komisi ${input.commissionType} invoice ${input.invoiceNumber}`,
        input.occurredAt,
      ],
    );

    await this.db.query(
      `UPDATE commission_logs
          SET wallet_transaction_id = $2::bigint, updated_at = now()
        WHERE id = $1::bigint`,
      [input.commissionLogId, toBigInt(txn[0]!.id)],
    );
  }

  async getCommissionRecipient(customerId: bigint): Promise<{
    agent_id: bigint | null;
    agent_kode: string | null;
    commission_onetime_idr: bigint | null;
    commission_recurring_idr: bigint | null;
    commission_hold_days: number | null;
  } | null> {
    const { rows } = await this.db.query<{
      agent_id: bigint | null;
      agent_kode: string | null;
      commission_onetime_idr: bigint | null;
      commission_recurring_idr: bigint | null;
      commission_hold_days: number | null;
    }>(
      `SELECT a.id             AS agent_id,
              a.kode_agen      AS agent_kode,
              COALESCE(p.commission_onetime_idr,  a.komisi_onetime_idr)   AS commission_onetime_idr,
              COALESCE(p.commission_recurring_idr, a.komisi_recurring_idr) AS commission_recurring_idr,
              a.commission_hold_days
         FROM customers c
         LEFT JOIN agents a ON a.id = c.agent_id AND a.is_active AND a.deleted_at IS NULL
         LEFT JOIN service_plans p ON p.id = c.plan_id
        WHERE c.id = $1::bigint
          AND c.agent_id IS NOT NULL`,
      [customerId],
    );
    const r = rows[0];
    if (!r || r.agent_id === null || r.agent_id === undefined) return null;
    return {
      agent_id: toBigInt(r.agent_id),
      agent_kode: r.agent_kode,
      commission_onetime_idr:
        r.commission_onetime_idr !== null && r.commission_onetime_idr !== undefined
          ? toBigInt(r.commission_onetime_idr)
          : null,
      commission_recurring_idr:
        r.commission_recurring_idr !== null && r.commission_recurring_idr !== undefined
          ? toBigInt(r.commission_recurring_idr)
          : null,
      commission_hold_days:
        r.commission_hold_days !== null && r.commission_hold_days !== undefined
          ? Number(r.commission_hold_days)
          : null,
    };
  }

  async insertOutboxEvent(input: {
    aggregateType: string;
    aggregateId: bigint;
    eventType: string;
    queueName: string;
    dedupeKey: string | null;
    payload: Record<string, unknown>;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [
        input.aggregateType,
        input.aggregateId,
        input.eventType,
        input.queueName,
        input.dedupeKey,
        JSON.stringify(input.payload),
      ],
    );
  }
}