/**
 * PaymentDao — Query pembacaan riwayat pembayaran (read-only) untuk dashboard.
 * ---------------------------------------------------------------------------
 * Semua kolom eksplisit (tanpa SELECT *). Uang BIGINT dikonversi ke string di
 * layer service.
 */
import type { TxClient } from '../../../core/database/transaction.js';

export interface PaymentSummaryRow {
  readonly id: bigint;
  readonly payment_reference: string;
  readonly invoice_id: bigint | null;
  readonly invoice_number: string | null;
  readonly customer_id: bigint | null;
  readonly customer_code: string | null;
  readonly customer_name: string | null;
  readonly provider: string;
  readonly payment_method: string;
  readonly provider_transaction_id: string | null;
  readonly amount_idr: bigint;
  readonly admin_fee_idr: bigint;
  readonly unique_code: number | null;
  readonly sender_bank: string | null;
  readonly sender_name: string | null;
  readonly sender_bank_ref: string | null;
  readonly payment_status: string;
  readonly signature_valid: boolean;
  readonly received_at: string;
  readonly settled_at: string | null;
  readonly reconciled_at: string | null;
}

export interface PaymentListFilter {
  readonly provider?: string | undefined;
  readonly status?: string | undefined;
  readonly search?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

export class PaymentDao {
  constructor(private readonly db: TxClient) {}

  async list(filter: PaymentListFilter): Promise<{ rows: PaymentSummaryRow[]; total: number }> {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (filter.provider !== undefined && filter.provider.trim() !== '') {
      values.push(filter.provider.trim());
      conditions.push(`p.provider = $${values.length}`);
    }
    if (filter.status !== undefined && filter.status.trim() !== '') {
      values.push(filter.status.trim());
      conditions.push(`p.payment_status = $${values.length}`);
    }
    if (filter.search !== undefined && filter.search.trim() !== '') {
      values.push(`%${filter.search.trim()}%`);
      const idx = values.length;
      conditions.push(
        `(p.payment_reference ILIKE $${idx} OR COALESCE(i.invoice_number, '') ILIKE $${idx} OR COALESCE(c.full_name, '') ILIKE $${idx} OR COALESCE(c.customer_code, '') ILIKE $${idx} OR COALESCE(p.provider_transaction_id, '') ILIKE $${idx})`,
      );
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countSql = `
      SELECT count(*)::int AS total
        FROM payments p
        LEFT JOIN invoices i ON i.id = p.invoice_id
        LEFT JOIN customers c ON c.id = p.customer_id
       ${where}
    `;
    const { rows: countRows } = await this.db.query<{ total: number }>(countSql, values);
    const total = countRows[0]?.total ?? 0;

    values.push(filter.limit, filter.offset);
    const limitIdx = values.length - 1;
    const offsetIdx = values.length;

    const dataSql = `
      SELECT p.id,
             p.payment_reference,
             p.invoice_id,
             i.invoice_number,
             p.customer_id,
             c.customer_code,
             COALESCE(i.customer_name_snapshot, c.full_name) AS customer_name,
             p.provider,
             p.payment_method,
             p.provider_transaction_id,
             p.amount_idr,
             p.admin_fee_idr,
             p.unique_code,
             p.sender_bank,
             p.sender_name,
             p.sender_bank_ref,
             p.payment_status,
             p.signature_valid,
             p.received_at::text AS received_at,
             p.settled_at::text AS settled_at,
             p.reconciled_at::text AS reconciled_at
        FROM payments p
        LEFT JOIN invoices i ON i.id = p.invoice_id
        LEFT JOIN customers c ON c.id = p.customer_id
       ${where}
       ORDER BY p.received_at DESC, p.id DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `;
    const { rows } = await this.db.query<PaymentSummaryRow>(dataSql, values);
    return { rows, total };
  }
}
