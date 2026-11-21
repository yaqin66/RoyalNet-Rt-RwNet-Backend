import type { Connectable, ReleasableClient } from '../../../core/database/transaction.js';
import { withTransaction } from '../../../core/database/transaction.js';

export type ExpenseCategory =
  | 'bandwidth'
  | 'electricity'
  | 'material'
  | 'salary'
  | 'maintenance'
  | 'other';

export interface OperationalExpenseRow {
  id: string;
  expense_code: string;
  expense_date: string;
  category: ExpenseCategory;
  title: string;
  vendor_name: string | null;
  amount: number;
  payment_method: string;
  notes: string | null;
  created_at: string;
}

export class FinanceReportService {
  constructor(private readonly pool: Connectable<ReleasableClient>) {}

  /**
   * Ambil Laporan Laba Rugi, Arus Kas & ARPU untuk periode bulan tertentu (format: 'YYYY-MM')
   */
  async getMonthlyProfitLoss(monthParam?: string) {
    const targetMonth =
      monthParam && /^\d{4}-\d{2}$/.test(monthParam)
        ? monthParam
        : new Date().toISOString().slice(0, 7);

    // 1. Pendapatan Tagihan Lunas & Piutang pada bulan terpilih
    let grossRevenue = 0;
    let paidInvoiceCount = 0;
    let unpaidReceivable = 0;
    let unpaidInvoiceCount = 0;

    try {
      const revData = await withTransaction(this.pool, async (client) => {
        const res = await client.query<{
          paid_revenue: string;
          paid_invoice_count: string;
          unpaid_receivable: string;
          unpaid_invoice_count: string;
        }>(
          `SELECT
             COALESCE(SUM(CASE WHEN invoice_status = 'paid' THEN total_amount ELSE 0 END), 0)::text AS paid_revenue,
             COUNT(*) FILTER (WHERE invoice_status = 'paid')::text AS paid_invoice_count,
             COALESCE(SUM(CASE WHEN invoice_status IN ('issued', 'overdue', 'partial', 'unpaid') THEN total_amount ELSE 0 END), 0)::text AS unpaid_receivable,
             COUNT(*) FILTER (WHERE invoice_status IN ('issued', 'overdue', 'partial', 'unpaid'))::text AS unpaid_invoice_count
           FROM invoices
           WHERE TO_CHAR(COALESCE(due_date, period_start, created_at::date), 'YYYY-MM') = $1`,
          [targetMonth],
        );
        return res.rows[0];
      });
      grossRevenue = Number(revData?.paid_revenue ?? 0);
      paidInvoiceCount = Number(revData?.paid_invoice_count ?? 0);
      unpaidReceivable = Number(revData?.unpaid_receivable ?? 0);
      unpaidInvoiceCount = Number(revData?.unpaid_invoice_count ?? 0);
    } catch {
      try {
        const revFallback = await withTransaction(this.pool, async (client) => {
          const res = await client.query<{
            paid_revenue: string;
            paid_invoice_count: string;
            unpaid_receivable: string;
            unpaid_invoice_count: string;
          }>(
            `SELECT
               COALESCE(SUM(CASE WHEN status = 'paid' THEN COALESCE(total_amount, amount, 0) ELSE 0 END), 0)::text AS paid_revenue,
               COUNT(*) FILTER (WHERE status = 'paid')::text AS paid_invoice_count,
               COALESCE(SUM(CASE WHEN status NOT IN ('paid', 'cancelled') THEN COALESCE(total_amount, amount, 0) ELSE 0 END), 0)::text AS unpaid_receivable,
               COUNT(*) FILTER (WHERE status NOT IN ('paid', 'cancelled'))::text AS unpaid_invoice_count
             FROM invoices
             WHERE TO_CHAR(COALESCE(due_date, created_at::date), 'YYYY-MM') = $1`,
            [targetMonth],
          );
          return res.rows[0];
        });
        grossRevenue = Number(revFallback?.paid_revenue ?? 0);
        paidInvoiceCount = Number(revFallback?.paid_invoice_count ?? 0);
        unpaidReceivable = Number(revFallback?.unpaid_receivable ?? 0);
        unpaidInvoiceCount = Number(revFallback?.unpaid_invoice_count ?? 0);
      } catch {
        grossRevenue = 0;
      }
    }

    // 2. Total Komisi Mitra / Agen (transaksi terpisah agar tidak membatalkan query lain)
    let agentCommissionTotal = 0;
    try {
      agentCommissionTotal = await withTransaction(this.pool, async (client) => {
        const commRes = await client.query<{ total_comm: string }>(
          `SELECT COALESCE(SUM(amount), 0)::text AS total_comm
             FROM agent_commissions
            WHERE TO_CHAR(created_at, 'YYYY-MM') = $1`,
          [targetMonth],
        );
        return Number(commRes.rows[0]?.total_comm ?? 0);
      });
    } catch {
      agentCommissionTotal = 0;
    }

    // 3. Total OPEX & Breakdown per Kategori
    const categoryBreakdown = await withTransaction(this.pool, async (client) => {
      const opexSumRes = await client.query<{ category: ExpenseCategory; total: string }>(
        `SELECT category, COALESCE(SUM(amount), 0)::text AS total
           FROM operational_expenses
          WHERE TO_CHAR(expense_date, 'YYYY-MM') = $1
          GROUP BY category
          ORDER BY SUM(amount) DESC`,
        [targetMonth],
      );
      return opexSumRes.rows.map((r) => ({
        category: r.category,
        total: Number(r.total),
      }));
    });

    const totalOpex = categoryBreakdown.reduce((acc, item) => acc + item.total, 0);

    // 4. Pelanggan Aktif & ARPU
    let activeCustomers = 0;
    try {
      activeCustomers = await withTransaction(this.pool, async (client) => {
        const custRes = await client.query<{ active_count: string }>(
          `SELECT COUNT(*)::text AS active_count
             FROM customers
            WHERE deleted_at IS NULL AND customer_status = 'active'`,
        );
        return Number(custRes.rows[0]?.active_count ?? 0);
      });
    } catch {
      try {
        activeCustomers = await withTransaction(this.pool, async (client) => {
          const custFallback = await client.query<{ active_count: string }>(
            `SELECT COUNT(*)::text AS active_count FROM customers WHERE deleted_at IS NULL`,
          );
          return Number(custFallback.rows[0]?.active_count ?? 0);
        });
      } catch {
        activeCustomers = 0;
      }
    }

    const totalExpenses = totalOpex + agentCommissionTotal;
    const netProfit = grossRevenue - totalExpenses;
    const profitMarginPct =
      grossRevenue > 0 ? Number(((netProfit / grossRevenue) * 100).toFixed(1)) : 0;
    const arpu = activeCustomers > 0 ? Math.round(grossRevenue / activeCustomers) : 0;

    // 5. Tren 6 Bulan Terakhir
    let monthlyTrend: Array<{ month: string; revenue: number; opex: number; netProfit: number }> = [];
    try {
      monthlyTrend = await withTransaction(this.pool, async (client) => {
        const trendRes = await client.query<{
          ym: string;
          revenue: string;
          opex: string;
        }>(
          `WITH months AS (
             SELECT TO_CHAR(date_trunc('month', CURRENT_DATE) - (n || ' months')::interval, 'YYYY-MM') AS ym
             FROM generate_series(5, 0, -1) AS n
           ),
           rev AS (
             SELECT TO_CHAR(COALESCE(due_date, period_start, created_at::date), 'YYYY-MM') AS ym,
                    SUM(total_amount) AS total
               FROM invoices
              WHERE invoice_status = 'paid'
              GROUP BY 1
           ),
           exp AS (
             SELECT TO_CHAR(expense_date, 'YYYY-MM') AS ym,
                    SUM(amount) AS total
               FROM operational_expenses
              GROUP BY 1
           )
           SELECT m.ym,
                  COALESCE(rev.total, 0)::text AS revenue,
                  COALESCE(exp.total, 0)::text AS opex
             FROM months m
             LEFT JOIN rev ON rev.ym = m.ym
             LEFT JOIN exp ON exp.ym = m.ym
            ORDER BY m.ym ASC`,
        );

        return trendRes.rows.map((row) => {
          const rev = Number(row.revenue);
          const exp = Number(row.opex);
          return {
            month: row.ym,
            revenue: rev,
            opex: exp,
            netProfit: rev - exp,
          };
        });
      });
    } catch {
      monthlyTrend = [];
    }

    return {
      month: targetMonth,
      summary: {
        grossRevenue,
        paidInvoiceCount,
        unpaidReceivable,
        unpaidInvoiceCount,
        totalOpex,
        agentCommissionTotal,
        totalExpenses,
        netProfit,
        profitMarginPct,
        activeCustomers,
        arpu,
      },
      categoryBreakdown,
      monthlyTrend,
    };
  }

  async listExpenses(monthParam?: string): Promise<OperationalExpenseRow[]> {
    const targetMonth =
      monthParam && /^\d{4}-\d{2}$/.test(monthParam)
        ? monthParam
        : new Date().toISOString().slice(0, 7);

    return withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<{
        id: string;
        expense_code: string;
        expense_date: string;
        category: ExpenseCategory;
        title: string;
        vendor_name: string | null;
        amount: string;
        payment_method: string;
        notes: string | null;
        created_at: string;
      }>(
        `SELECT id::text,
                expense_code,
                TO_CHAR(expense_date, 'YYYY-MM-DD') AS expense_date,
                category,
                title,
                vendor_name,
                amount::text AS amount,
                payment_method,
                notes,
                created_at::text AS created_at
           FROM operational_expenses
          WHERE TO_CHAR(expense_date, 'YYYY-MM') = $1
          ORDER BY expense_date DESC, id DESC`,
        [targetMonth],
      );

      return rows.map((r) => ({
        ...r,
        amount: Number(r.amount),
      }));
    });
  }

  async createExpense(input: {
    expenseDate: string;
    category: ExpenseCategory;
    title: string;
    vendorName?: string | null;
    amount: number;
    paymentMethod?: string;
    notes?: string | null;
    createdBy?: string | null;
  }): Promise<OperationalExpenseRow> {
    return withTransaction(this.pool, async (client) => {
      const code = `OPX-${Date.now().toString().slice(-6)}`;
      const { rows } = await client.query<{
        id: string;
        expense_code: string;
        expense_date: string;
        category: ExpenseCategory;
        title: string;
        vendor_name: string | null;
        amount: string;
        payment_method: string;
        notes: string | null;
        created_at: string;
      }>(
        `INSERT INTO operational_expenses (
           expense_code, expense_date, category, title,
           vendor_name, amount, payment_method, notes, created_by
         ) VALUES (
           $1, $2::date, $3, $4,
           $5, $6::numeric, $7, $8, $9
         )
         RETURNING id::text,
                   expense_code,
                   TO_CHAR(expense_date, 'YYYY-MM-DD') AS expense_date,
                   category,
                   title,
                   vendor_name,
                   amount::text AS amount,
                   payment_method,
                   notes,
                   created_at::text AS created_at`,
        [
          code,
          input.expenseDate,
          input.category,
          input.title.trim(),
          input.vendorName?.trim() || null,
          input.amount,
          input.paymentMethod || 'transfer',
          input.notes?.trim() || null,
          input.createdBy ?? null,
        ],
      );

      const saved = rows[0]!;
      return {
        ...saved,
        amount: Number(saved.amount),
      };
    });
  }

  async updateExpense(
    id: string,
    input: {
      expenseDate: string;
      category: ExpenseCategory;
      title: string;
      vendorName?: string | null;
      amount: number;
      paymentMethod?: string;
      notes?: string | null;
    },
  ): Promise<OperationalExpenseRow | null> {
    return withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<{
        id: string;
        expense_code: string;
        expense_date: string;
        category: ExpenseCategory;
        title: string;
        vendor_name: string | null;
        amount: string;
        payment_method: string;
        notes: string | null;
        created_at: string;
      }>(
        `UPDATE operational_expenses
            SET expense_date = $2::date,
                category = $3,
                title = $4,
                vendor_name = $5,
                amount = $6::numeric,
                payment_method = COALESCE($7, payment_method),
                notes = $8,
                updated_at = NOW()
          WHERE id::text = $1
          RETURNING id::text,
                    expense_code,
                    TO_CHAR(expense_date, 'YYYY-MM-DD') AS expense_date,
                    category,
                    title,
                    vendor_name,
                    amount::text AS amount,
                    payment_method,
                    notes,
                    created_at::text AS created_at`,
        [
          id,
          input.expenseDate,
          input.category,
          input.title.trim(),
          input.vendorName?.trim() || null,
          input.amount,
          input.paymentMethod ?? null,
          input.notes?.trim() || null,
        ],
      );
      if (!rows[0]) return null;
      return {
        ...rows[0],
        amount: Number(rows[0].amount),
      };
    });
  }

  async deleteExpense(id: string): Promise<boolean> {
    return withTransaction(this.pool, async (client) => {
      const res = await client.query(`DELETE FROM operational_expenses WHERE id::text = $1`, [id]);
      return (res.rowCount ?? 0) > 0;
    });
  }
}