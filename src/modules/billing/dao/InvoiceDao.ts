/**
 * InvoiceDao — Akses data penagihan & penerbitan invoice.
 * ---------------------------------------------------------------------------
 * ATURAN (.clinerules §1):
 *  - DILARANG `SELECT *`; semua kolom ditulis eksplisit.
 *  - Raw SQL parameterized ($1, $2, ...).
 *  - Uang = BIGINT rupiah utuh.
 */
import type { TxClient } from '../../../core/database/transaction.js';

export interface InvoiceRow {
  readonly id: bigint;
  readonly invoice_number: string;
  readonly customer_id: bigint;
  readonly customer_code: string;
  readonly customer_name_snapshot: string;
  readonly invoice_type: string;
  readonly plan_id: bigint | null;
  readonly billing_period_start: string | null;
  readonly billing_period_end: string | null;
  readonly issue_date: string;
  readonly due_date: string;
  readonly plan_price_snapshot_idr: bigint;
  readonly subtotal_idr: bigint;
  readonly discount_idr: bigint;
  readonly adjustment_idr: bigint;
  readonly ppn_rate_percent: string;
  readonly ppn_idr: bigint;
  readonly total_idr: bigint;
  readonly paid_amount_idr: bigint;
  readonly prorated_days: number | null;
  readonly proration_factor: string | null;
  readonly is_prorated: boolean;
  readonly payment_method: string | null;
  readonly payment_channel_id: bigint | null;
  readonly unique_code: number | null;
  readonly unique_code_active: boolean;
  readonly payment_reference: string | null;
  readonly va_number: string | null;
  readonly invoice_status: string;
  readonly is_renewal: boolean;
  readonly renewal_applied: boolean;
  readonly paid_at: Date | null;
  readonly cancelled_at: Date | null;
  readonly cancel_reason: string | null;
  readonly parent_invoice_id: bigint | null;
  readonly notes: string | null;
  readonly created_at: Date;
}

export interface InvoiceItemRow {
  readonly id: bigint;
  readonly invoice_id: bigint;
  readonly item_kind: string;
  readonly item_code: string | null;
  readonly description: string;
  readonly quantity: number;
  readonly unit_price_idr: bigint;
  readonly line_total_idr: bigint;
  readonly sort_order: number;
}

export interface InvoiceFilter {
  readonly customerId?: bigint;
  readonly status?: string;
  readonly invoiceType?: string;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
}

const INVOICE_COLUMNS = `
  id, invoice_number, customer_id, customer_code, customer_name_snapshot,
  invoice_type, plan_id, billing_period_start::text, billing_period_end::text,
  issue_date::text, due_date::text, plan_price_snapshot_idr,
  subtotal_idr, discount_idr, adjustment_idr, ppn_rate_percent::text,
  ppn_idr, total_idr, paid_amount_idr, prorated_days, proration_factor::text,
  is_prorated, payment_method, payment_channel_id, unique_code,
  unique_code_active, payment_reference, va_number, invoice_status,
  is_renewal, renewal_applied, paid_at, cancelled_at, cancel_reason,
  parent_invoice_id, notes, created_at
`;

export class InvoiceDao {
  constructor(private readonly db: TxClient) {}

  async list(filter: InvoiceFilter): Promise<{ rows: InvoiceRow[]; total: number }> {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (filter.customerId) {
      values.push(filter.customerId);
      conditions.push(`customer_id = $${values.length}`);
    }

    if (filter.status) {
      values.push(filter.status);
      conditions.push(`invoice_status = $${values.length}`);
    }

    if (filter.invoiceType) {
      values.push(filter.invoiceType);
      conditions.push(`invoice_type = $${values.length}`);
    }

    if (filter.search && filter.search.trim() !== '') {
      values.push(`%${filter.search.trim()}%`);
      const idx = values.length;
      conditions.push(`(invoice_number ILIKE $${idx} OR customer_code ILIKE $${idx} OR customer_name_snapshot ILIKE $${idx})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countSql = `SELECT count(*)::int AS total FROM invoices ${whereClause}`;
    const { rows: countRows } = await this.db.query<{ total: number }>(countSql, values);
    const total = countRows[0]?.total ?? 0;

    const limit = Math.min(Math.max(filter.limit, 1), 100);
    const offset = Math.max(filter.offset, 0);
    values.push(limit, offset);

    const dataSql = `
      SELECT ${INVOICE_COLUMNS}
        FROM invoices
       ${whereClause}
       ORDER BY id DESC
       LIMIT $${values.length - 1} OFFSET $${values.length}
    `;

    const { rows } = await this.db.query<InvoiceRow>(dataSql, values);
    return { rows, total };
  }

  async findById(id: bigint): Promise<InvoiceRow | null> {
    const sql = `SELECT ${INVOICE_COLUMNS} FROM invoices WHERE id = $1 LIMIT 1`;
    const { rows } = await this.db.query<InvoiceRow>(sql, [id]);
    return rows[0] ?? null;
  }

  async findByInvoiceNumber(number: string): Promise<InvoiceRow | null> {
    const sql = `SELECT ${INVOICE_COLUMNS} FROM invoices WHERE invoice_number = $1 LIMIT 1`;
    const { rows } = await this.db.query<InvoiceRow>(sql, [number]);
    return rows[0] ?? null;
  }

  async getItems(invoiceId: bigint): Promise<InvoiceItemRow[]> {
    const sql = `
      SELECT id, invoice_id, item_kind, item_code, description,
             quantity, unit_price_idr, line_total_idr, sort_order
        FROM invoice_items
       WHERE invoice_id = $1
       ORDER BY sort_order ASC, id ASC
    `;
    const { rows } = await this.db.query<InvoiceItemRow>(sql, [invoiceId]);
    return rows;
  }

  async getProrationFactor(
    startDate: string,
    endDate: string,
    minDays = 0,
  ): Promise<{ daysUsed: number; daysInMonth: number; factor: number }> {
    const sql = `SELECT days_used, days_in_month, factor::float FROM fn_proration_factor($1::date, $2::date, $3::smallint)`;
    const { rows } = await this.db.query<{ days_used: number; days_in_month: number; factor: number }>(sql, [
      startDate,
      endDate,
      minDays,
    ]);
    const r = rows[0]!;
    return { daysUsed: r.days_used, daysInMonth: r.days_in_month, factor: r.factor };
  }

  async calculateRenewalEndDate(oldEndDate: string, months = 1): Promise<string> {
    const sql = `SELECT fn_renewal_end_date($1::date, $2::int)::text AS end_date`;
    const { rows } = await this.db.query<{ end_date: string }>(sql, [oldEndDate, months]);
    return rows[0]!.end_date;
  }

  async acquireNextUniqueCode(): Promise<number> {
    const sql = `
      SELECT gs.num
        FROM generate_series(100, 999) AS gs(num)
       WHERE NOT EXISTS (
         SELECT 1 FROM invoices i
          WHERE i.unique_code = gs.num
            AND i.unique_code_active = TRUE
       )
       ORDER BY random()
       LIMIT 1
    `;
    const { rows } = await this.db.query<{ num: number }>(sql);
    if (!rows[0]) {
      throw new Error('Alokasi unique_code penuh (rentang 100-999 telah terpakai semua)');
    }
    return rows[0].num;
  }

  async checkExistingPeriodInvoice(
    customerId: bigint,
    invoiceType: string,
    periodStart: string,
  ): Promise<boolean> {
    const sql = `
      SELECT 1 FROM invoices
       WHERE customer_id = $1
         AND invoice_type = $2
         AND billing_period_start = $3::date
         AND invoice_status NOT IN ('cancelled', 'void')
       LIMIT 1
    `;
    const { rows } = await this.db.query(sql, [customerId, invoiceType, periodStart]);
    return rows.length > 0;
  }

  async insertInvoice(input: {
    invoiceNumber: string;
    customerId: bigint;
    customerCode: string;
    customerNameSnapshot: string;
    invoiceType: string;
    planId: bigint | null;
    billingPeriodStart: string | null;
    billingPeriodEnd: string | null;
    issueDate: string;
    dueDate: string;
    planPriceSnapshotIdr: bigint;
    subtotalIdr: bigint;
    discountIdr?: bigint;
    adjustmentIdr?: bigint;
    ppnRatePercent?: number;
    ppnIdr: bigint;
    totalIdr: bigint;
    proratedDays?: number | null;
    prorationFactor?: number | null;
    isProrated?: boolean;
    paymentMethod?: string | null;
    uniqueCode?: number | null;
    uniqueCodeActive?: boolean;
    isRenewal?: boolean;
    notes?: string | null;
  }): Promise<InvoiceRow> {
    const sql = `
      INSERT INTO invoices (
        invoice_number, customer_id, customer_code, customer_name_snapshot,
        invoice_type, plan_id, billing_period_start, billing_period_end,
        issue_date, due_date, plan_price_snapshot_idr,
        subtotal_idr, discount_idr, adjustment_idr, ppn_rate_percent,
        ppn_idr, total_idr, prorated_days, proration_factor,
        is_prorated, payment_method, unique_code, unique_code_active,
        invoice_status, is_renewal, notes
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7::date, $8::date,
        $9::date, $10::date, $11,
        $12, $13, $14, $15,
        $16, $17, $18, $19,
        $20, $21, $22, $23,
        'issued', $24, $25
      )
      RETURNING ${INVOICE_COLUMNS}
    `;

    const { rows } = await this.db.query<InvoiceRow>(sql, [
      input.invoiceNumber,
      input.customerId,
      input.customerCode,
      input.customerNameSnapshot,
      input.invoiceType,
      input.planId,
      input.billingPeriodStart,
      input.billingPeriodEnd,
      input.issueDate,
      input.dueDate,
      input.planPriceSnapshotIdr,
      input.subtotalIdr,
      input.discountIdr ?? 0n,
      input.adjustmentIdr ?? 0n,
      input.ppnRatePercent ?? 11.0,
      input.ppnIdr,
      input.totalIdr,
      input.proratedDays ?? null,
      input.prorationFactor ?? null,
      input.isProrated ?? false,
      input.paymentMethod ?? null,
      input.uniqueCode ?? null,
      input.uniqueCodeActive ?? false,
      input.isRenewal ?? false,
      input.notes ?? null,
    ]);

    return rows[0]!;
  }

  async insertItems(
    items: Array<{
      invoiceId: bigint;
      itemKind: string;
      itemCode?: string | null;
      description: string;
      quantity: number;
      unitPriceIdr: bigint;
      lineTotalIdr: bigint;
      sortOrder?: number;
    }>,
  ): Promise<void> {
    for (const item of items) {
      await this.db.query(
        `INSERT INTO invoice_items (
           invoice_id, item_kind, item_code, description,
           quantity, unit_price_idr, line_total_idr, sort_order
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          item.invoiceId,
          item.itemKind,
          item.itemCode ?? null,
          item.description,
          item.quantity,
          item.unitPriceIdr,
          item.lineTotalIdr,
          item.sortOrder ?? 0,
        ],
      );
    }
  }

  async updateStatus(
    id: bigint,
    status: string,
    cancelReason?: string,
  ): Promise<InvoiceRow | null> {
    const isCancel = status === 'cancelled';
    const sql = `
      UPDATE invoices
         SET invoice_status = $2,
             unique_code_active = CASE WHEN $2 IN ('paid', 'cancelled', 'void') THEN FALSE ELSE unique_code_active END,
             cancelled_at = CASE WHEN $3 = TRUE THEN now() ELSE cancelled_at END,
             cancel_reason = CASE WHEN $3 = TRUE THEN $4 ELSE cancel_reason END,
             updated_at = now(),
             record_version = record_version + 1
       WHERE id = $1
      RETURNING ${INVOICE_COLUMNS}
    `;
    const { rows } = await this.db.query<InvoiceRow>(sql, [id, status, isCancel, cancelReason ?? null]);
    return rows[0] ?? null;
  }
}


