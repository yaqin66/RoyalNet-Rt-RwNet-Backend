import type { Pool } from 'pg';

/**
 * Baris agregat dashboard. Semua nilai berasal dari SQL agregat (bukan hitungan
 * di layer TypeScript) sehingga invariant "angka tagihan tidak dihitung ulang di
 * kode" tetap terjaga. Uang = BIGINT rupiah, dikembalikan `pg` sebagai string.
 */
export interface DashboardSummaryRow {
  total_customers: string;
  active_customers: string;
  suspended_customers: string;
  isolated_customers: string;
  outstanding_invoices: string;
  outstanding_amount_idr: string;
  overdue_invoices: string;
  overdue_amount_idr: string;
  paid_invoices_this_month: string;
  revenue_this_month_idr: string;
  open_tickets: string;
  routers_total: string;
  routers_online: string;
  devices_installed: string;
}

export interface RecentInvoiceRow {
  id: string;
  invoice_number: string;
  customer_id: string;
  customer_name: string;
  invoice_status: string;
  invoice_type: string;
  total_amount_idr: string;
  due_date: string | null;
  issued_at: string | null;
}

export interface RecentPaymentRow {
  id: string;
  payment_reference: string;
  invoice_id: string | null;
  provider: string;
  payment_status: string;
  amount_idr: string;
  received_at: string;
  settled_at: string | null;
}

/**
 * DAO dashboard: read-only. Tidak ada DML, tidak ada `SELECT *`.
 * Kolom didaftarkan eksplisit dan status memakai nilai sah dari db/init.sql.
 */
export class DashboardDAO {
  constructor(private readonly pool: Pool) {}

  /** Agregat ringkasan dalam satu query (named prepared statement). */
  async getSummary(): Promise<DashboardSummaryRow> {
    const result = await this.pool.query<DashboardSummaryRow>({
      name: 'dashboard_summary',
      text: `
        SELECT
          (SELECT COUNT(*) FROM customers) AS total_customers,
          (SELECT COUNT(*) FROM customers WHERE customer_status = 'active') AS active_customers,
          (SELECT COUNT(*) FROM customers WHERE customer_status = 'suspended') AS suspended_customers,
          (SELECT COUNT(*) FROM customers WHERE isolate_status <> 'normal') AS isolated_customers,
          (SELECT COUNT(*) FROM invoices
            WHERE invoice_status IN ('issued', 'pending', 'partial', 'overpaid', 'expired')) AS outstanding_invoices,
          (SELECT COALESCE(SUM(total_idr - paid_amount_idr), 0) FROM invoices
            WHERE invoice_status IN ('issued', 'pending', 'partial', 'overpaid', 'expired')) AS outstanding_amount_idr,
          (SELECT COUNT(*) FROM invoices
            WHERE invoice_status IN ('issued', 'pending', 'partial', 'expired')
              AND due_date < CURRENT_DATE) AS overdue_invoices,
          (SELECT COALESCE(SUM(total_idr - paid_amount_idr), 0) FROM invoices
            WHERE invoice_status IN ('issued', 'pending', 'partial', 'expired')
              AND due_date < CURRENT_DATE) AS overdue_amount_idr,
          (SELECT COUNT(*) FROM invoices
            WHERE invoice_status = 'paid'
              AND (paid_at AT TIME ZONE 'Asia/Jakarta')::date
                  >= date_trunc('month', (now() AT TIME ZONE 'Asia/Jakarta'))::date) AS paid_invoices_this_month,
          (SELECT COALESCE(SUM(amount_paid_idr), 0) FROM invoices
            WHERE invoice_status = 'paid'
              AND (paid_at AT TIME ZONE 'Asia/Jakarta')::date
                  >= date_trunc('month', (now() AT TIME ZONE 'Asia/Jakarta'))::date) AS revenue_this_month_idr,
          (SELECT COUNT(*) FROM trouble_tickets
            WHERE ticket_status IN ('open', 'assigned', 'in_progress', 'waiting_parts', 'reopened')) AS open_tickets,
          (SELECT COUNT(*) FROM network_routers) AS routers_total,
          (SELECT COUNT(*) FROM network_routers WHERE is_active = TRUE) AS routers_online,
          (SELECT COUNT(*) FROM device_inventory WHERE device_status = 'installed') AS devices_installed
      `,
    });

    const row = result.rows[0];
    if (!row) {
      // Agregat tanpa GROUP BY selalu menghasilkan satu baris; ini hanya jaring
      // pengaman bila driver mengembalikan hasil kosong.
      throw new Error('dashboard_summary_returned_no_rows');
    }
    return row;
  }

  async getRecentInvoices(limit: number): Promise<RecentInvoiceRow[]> {
    const result = await this.pool.query<RecentInvoiceRow>(
      {
        name: 'dashboard_recent_invoices',
        text: `
          SELECT
            i.id,
            i.invoice_number,
            i.customer_id,
            i.customer_name_snapshot AS customer_name,
            i.invoice_status,
            i.invoice_type,
            i.total_idr AS total_amount_idr,
            i.due_date,
            i.issue_date AS issued_at
          FROM invoices i
          ORDER BY i.created_at DESC
          LIMIT $1
        `,
      },
      [limit],
    );

    return result.rows;
  }

  async getRecentPayments(limit: number): Promise<RecentPaymentRow[]> {
    const result = await this.pool.query<RecentPaymentRow>(
      {
        name: 'dashboard_recent_payments',
        text: `
          SELECT
            p.id,
            p.payment_reference,
            p.invoice_id,
            p.provider,
            p.payment_status,
            p.amount_idr,
            p.received_at,
            p.settled_at
          FROM payments p
          ORDER BY p.received_at DESC
          LIMIT $1
        `,
      },
      [limit],
    );

    return result.rows;
  }
}
