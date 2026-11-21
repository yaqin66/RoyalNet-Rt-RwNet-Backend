/**
 * InvoiceService — Aturan bisnis penagihan & penerbitan tagihan.
 * ---------------------------------------------------------------------------
 * INVARIAN:
 *  1. Uang SELALU BIGINT rupiah utuh (.clinerules §4).
 *  2. Prorata HANYA lewat `fn_proration_factor()` di PostgreSQL.
 *  3. Renewal HANYA lewat `fn_renewal_end_date()` di PostgreSQL.
 *  4. Data paket & customer di-snapshot saat invoice terbit.
 *  5. unique_code aktif hanya untuk `payment_method='bank_transfer'`.
 */
import { randomBytes } from 'node:crypto';
import type { Connectable, ReleasableClient } from '../../../core/database/transaction.js';
import { withTransaction } from '../../../core/database/transaction.js';
import { AppError } from '../../../core/errors/AppError.js';
import { ERROR_CODES } from '../../../core/errors/errorCodes.js';
import { calculatePpn, calculateTotal } from '../../../core/utils/money.js';
import { CustomerDao } from '../../customers/dao/CustomerDao.js';
import { ServicePlanDao } from '../../plans/dao/ServicePlanDao.js';
import { InvoiceDao, type InvoiceItemRow, type InvoiceRow } from '../dao/InvoiceDao.js';

export interface InvoiceDto {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly customerId: string;
  readonly customerCode: string;
  readonly customerNameSnapshot: string;
  readonly invoiceType: string;
  readonly planId: string | null;
  readonly billingPeriodStart: string | null;
  readonly billingPeriodEnd: string | null;
  readonly issueDate: string;
  readonly dueDate: string;
  readonly planPriceSnapshotIdr: string;
  readonly subtotalIdr: string;
  readonly discountIdr: string;
  readonly adjustmentIdr: string;
  readonly ppnRatePercent: string;
  readonly ppnIdr: string;
  readonly totalIdr: string;
  readonly paidAmountIdr: string;
  readonly proratedDays: number | null;
  readonly prorationFactor: string | null;
  readonly isProrated: boolean;
  readonly paymentMethod: string | null;
  readonly uniqueCode: number | null;
  readonly uniqueCodeActive: boolean;
  readonly invoiceStatus: string;
  readonly isRenewal: boolean;
  readonly renewalApplied: boolean;
  readonly paidAt: string | null;
  readonly items?: InvoiceItemDto[];
  readonly createdAt: string;
}

export interface InvoiceItemDto {
  readonly id: string;
  readonly itemKind: string;
  readonly itemCode: string | null;
  readonly description: string;
  readonly quantity: number;
  readonly unitPriceIdr: string;
  readonly lineTotalIdr: string;
}

export function toInvoiceDto(row: InvoiceRow, items?: InvoiceItemRow[]): InvoiceDto {
  return {
    id: row.id.toString(),
    invoiceNumber: row.invoice_number,
    customerId: row.customer_id.toString(),
    customerCode: row.customer_code,
    customerNameSnapshot: row.customer_name_snapshot,
    invoiceType: row.invoice_type,
    planId: row.plan_id ? row.plan_id.toString() : null,
    billingPeriodStart: row.billing_period_start,
    billingPeriodEnd: row.billing_period_end,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    planPriceSnapshotIdr: row.plan_price_snapshot_idr.toString(),
    subtotalIdr: row.subtotal_idr.toString(),
    discountIdr: row.discount_idr.toString(),
    adjustmentIdr: row.adjustment_idr.toString(),
    ppnRatePercent: row.ppn_rate_percent,
    ppnIdr: row.ppn_idr.toString(),
    totalIdr: row.total_idr.toString(),
    paidAmountIdr: row.paid_amount_idr.toString(),
    proratedDays: row.prorated_days,
    prorationFactor: row.proration_factor,
    isProrated: row.is_prorated,
    paymentMethod: row.payment_method,
    uniqueCode: row.unique_code,
    uniqueCodeActive: row.unique_code_active,
    invoiceStatus: row.invoice_status,
    isRenewal: row.is_renewal,
    renewalApplied: row.renewal_applied,
    paidAt: row.paid_at ? row.paid_at.toISOString() : null,
    items: items?.map((i) => ({
      id: i.id.toString(),
      itemKind: i.item_kind,
      itemCode: i.item_code,
      description: i.description,
      quantity: i.quantity,
      unitPriceIdr: i.unit_price_idr.toString(),
      lineTotalIdr: i.line_total_idr.toString(),
    })),
    createdAt: row.created_at.toISOString(),
  };
}

export interface IssueInvoiceInput {
  readonly customerPublicId: string;
  readonly invoiceType: 'monthly' | 'installation' | 'prorate';
  readonly periodStart: string; // YYYY-MM-DD
  readonly periodEnd: string;   // YYYY-MM-DD
  readonly paymentMethod?: 'bank_transfer' | 'va_midtrans' | 'qris' | 'cash' | 'agent_wallet';
  readonly discountIdr?: bigint;
  readonly notes?: string;
}

export class InvoiceService {
  constructor(private readonly pool: Connectable<ReleasableClient>) {}

  async listInvoices(filter: {
    customerId?: bigint;
    status?: string;
    invoiceType?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ data: InvoiceDto[]; total: number; limit: number; offset: number }> {
    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 100);
    const offset = Math.max(filter.offset ?? 0, 0);

    return withTransaction(this.pool, async (client) => {
      const dao = new InvoiceDao(client);
      const { rows, total } = await dao.list({ ...filter, limit, offset });
      return { data: rows.map((r) => toInvoiceDto(r)), total, limit, offset };
    });
  }

  async getInvoiceByNumber(number: string): Promise<InvoiceDto> {
    return withTransaction(this.pool, async (client) => {
      const dao = new InvoiceDao(client);
      const invoice = await dao.findByInvoiceNumber(number);
      if (!invoice) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, `Invoice ${number} tidak ditemukan`);
      }
      const items = await dao.getItems(invoice.id);
      return toInvoiceDto(invoice, items);
    });
  }

  async issueInvoice(input: IssueInvoiceInput): Promise<InvoiceDto> {
    const paymentMethod = input.paymentMethod ?? 'bank_transfer';

    return withTransaction(this.pool, async (client) => {
      const custDao = new CustomerDao(client);
      const customer = await custDao.findByPublicId(input.customerPublicId);
      if (!customer) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Pelanggan tidak ditemukan');
      }

      if (!customer.plan_id) {
        throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Pelanggan belum memilih paket layanan');
      }

      const planDao = new ServicePlanDao(client);
      const plan = await planDao.findById(customer.plan_id);
      if (!plan) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Paket layanan pelanggan tidak ditemukan');
      }

      const invoiceDao = new InvoiceDao(client);

      const alreadyIssued = await invoiceDao.checkExistingPeriodInvoice(
        customer.id,
        input.invoiceType,
        input.periodStart,
      );
      if (alreadyIssued) {
        throw new AppError(
          ERROR_CODES.CONFLICT,
          409,
          `Invoice ${input.invoiceType} untuk periode mulai ${input.periodStart} sudah pernah diterbitkan`,
        );
      }

      let subtotalIdr = plan.monthly_price_idr;
      let proratedDays: number | null = null;
      let prorationFactor: number | null = null;
      let isProrated = false;

      if (input.invoiceType === 'prorate') {
        const factorResult = await invoiceDao.getProrationFactor(
          input.periodStart,
          input.periodEnd,
          plan.min_proration_days,
        );
        proratedDays = factorResult.daysUsed;
        prorationFactor = factorResult.factor;
        isProrated = true;
        subtotalIdr = BigInt(Math.round(Number(plan.monthly_price_idr) * factorResult.factor));
      }

      const taxRate = Number(plan.tax_rate_percent);
      const discountIdr = input.discountIdr ?? 0n;
      const ppnIdr = calculatePpn(subtotalIdr, taxRate);
      const totalIdr = calculateTotal(subtotalIdr, ppnIdr, discountIdr);

      let uniqueCode: number | null = null;
      let uniqueCodeActive = false;
      if (paymentMethod === 'bank_transfer') {
        uniqueCode = await invoiceDao.acquireNextUniqueCode();
        uniqueCodeActive = true;
      }

      const invoiceNumber = generateInvoiceNumber();
      const issueDate = new Date().toISOString().slice(0, 10);
      const dueDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

      const isRenewal = input.invoiceType === 'monthly';

      const created = await invoiceDao.insertInvoice({
        invoiceNumber,
        customerId: customer.id,
        customerCode: customer.customer_code,
        customerNameSnapshot: customer.full_name,
        invoiceType: input.invoiceType,
        planId: plan.id,
        billingPeriodStart: input.periodStart,
        billingPeriodEnd: input.periodEnd,
        issueDate,
        dueDate,
        planPriceSnapshotIdr: plan.monthly_price_idr,
        subtotalIdr,
        discountIdr,
        adjustmentIdr: 0n,
        ppnRatePercent: taxRate,
        ppnIdr,
        totalIdr,
        proratedDays,
        prorationFactor,
        isProrated,
        paymentMethod,
        uniqueCode,
        uniqueCodeActive,
        isRenewal,
        notes: input.notes,
      });

      await invoiceDao.insertItems([
        {
          invoiceId: created.id,
          itemKind: input.invoiceType === 'prorate' ? 'prorate' : 'subscription',
          itemCode: plan.kode,
          description: `Langganan Internet ${plan.nama} (${input.periodStart} s/d ${input.periodEnd})`,
          quantity: 1,
          unitPriceIdr: subtotalIdr,
          lineTotalIdr: subtotalIdr,
          sortOrder: 1,
        },
      ]);

      const items = await invoiceDao.getItems(created.id);
      return toInvoiceDto(created, items);
    });
  }

  async cancelInvoice(id: bigint, reason: string): Promise<InvoiceDto> {
    return withTransaction(this.pool, async (client) => {
      const dao = new InvoiceDao(client);
      const invoice = await dao.findById(id);
      if (!invoice) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Invoice tidak ditemukan');
      }
      if (invoice.invoice_status === 'paid') {
        throw new AppError(ERROR_CODES.VALIDATION_FAILED, 422, 'Invoice yang sudah lunas tidak dapat dibatalkan');
      }

      const updated = await dao.updateStatus(id, 'cancelled', reason);
      return toInvoiceDto(updated!);
    });
  }
}

function generateInvoiceNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = randomBytes(3).toString('hex').toUpperCase();
  return `INV-${datePart}-${randPart}`;
}


