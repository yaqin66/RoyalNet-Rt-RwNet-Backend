/**
 * PortalDao — SATU-SATUNYA tempat SQL portal pelanggan ditulis.
 * ---------------------------------------------------------------------------
 * Aturan yang dipegang (lihat `.clinerules`):
 *  - Raw SQL parameterized ($1, $2, ...). Tidak ada interpolasi variabel.
 *  - Kolom eksplisit; TIDAK pernah `SELECT *`.
 *  - Setiap query pelanggan WAJIB memakai `WHERE customer_id = $1` agar satu
 *    pelanggan tidak bisa membaca data pelanggan lain (IDOR).
 *  - Hasil berupa baris mentah `pg` (snake_case); mapping DTO di service.
 */
import type { TxClient } from '../../../core/database/transaction.js';

export interface PortalAccountRow {
  readonly user_id: bigint;
  readonly public_id: string;
  readonly username: string;
  readonly password_hash: string;
  readonly full_name: string;
  readonly user_role: string;
  readonly is_active: boolean;
  readonly failed_login_count: number;
  readonly locked_until: Date | null;
  readonly customer_id: bigint;
  readonly customer_public_id: string;
  readonly customer_code: string;
}

export interface PortalProfileRow {
  readonly customer_id: bigint;
  readonly public_id: string;
  readonly customer_code: string;
  readonly full_name: string;
  readonly phone: string;
  readonly email: string | null;
  readonly address: string | null;
  readonly service_type: string;
  readonly pppoe_username: string | null;
  readonly customer_status: string;
  readonly isolate_status: string;
  readonly isolated_at: Date | null;
  readonly subscription_start_date: Date | null;
  readonly subscription_end_date: Date | null;
  readonly billing_cycle_day: number | null;
  readonly promise_to_pay_date: Date | null;
  readonly promise_to_pay_until: Date | null;
  readonly promise_to_pay_count: number;
  readonly balance_idr: bigint;
  readonly plan_id: bigint | null;
  readonly plan_nama: string | null;
  readonly plan_speed_down_kbps: number | null;
  readonly plan_speed_up_kbps: number | null;
  readonly plan_monthly_price_idr: bigint | null;
  readonly plan_mikrotik_profile_name: string | null;
}

export interface PortalInvoiceRow {
  readonly id: bigint;
  readonly invoice_number: string;
  readonly invoice_type: string;
  readonly invoice_status: string;
  readonly issue_date: Date;
  readonly due_date: Date;
  readonly billing_period_start: Date | null;
  readonly billing_period_end: Date | null;
  readonly total_idr: bigint;
  readonly paid_amount_idr: bigint;
  readonly outstanding_idr: bigint;
  readonly unique_code: number | null;
  readonly unique_code_active: boolean;
  readonly va_number: string | null;
  readonly payment_method: string | null;
  readonly paid_at: Date | null;
}

export interface PortalOutstandingRow {
  readonly invoice_id: bigint | null;
  readonly invoice_number: string | null;
  readonly due_date: Date | null;
  readonly outstanding_idr: bigint;
  readonly open_invoice_count: number;
}

export interface PortalTicketRow {
  readonly id: bigint;
  readonly ticket_number: string;
  readonly judul: string;
  readonly deskripsi: string | null;
  readonly priority: string;
  readonly status: string;
  readonly resolution_note: string | null;
  readonly resolved_at: Date | null;
  readonly created_at: Date;
}

const PORTAL_ACCOUNT_SELECT = `
  SELECT u.id                  AS user_id,
         u.public_id::text     AS public_id,
         u.username,
         u.password_hash,
         u.full_name,
         u.user_role,
         u.is_active,
         u.failed_login_count,
         u.locked_until,
         c.id                  AS customer_id,
         c.public_id::text     AS customer_public_id,
         c.customer_code
    FROM users u
    JOIN customers c ON c.user_id = u.id
   WHERE c.deleted_at IS NULL
     AND c.customer_status NOT IN ('terminated', 'dismantled')
`;

export class PortalDao {
  constructor(private readonly db: TxClient) {}

  async findAccountByCustomerCode(customerCode: string): Promise<PortalAccountRow | null> {
    const { rows } = await this.db.query<PortalAccountRow>(
      `${PORTAL_ACCOUNT_SELECT}
        AND u.user_role = 'customer'
        AND lower(c.customer_code) = lower($1)
        LIMIT 1`,
      [customerCode],
    );
    return rows[0] ?? null;
  }

  async findAccountByPublicId(publicId: string): Promise<PortalAccountRow | null> {
    const { rows } = await this.db.query<PortalAccountRow>(
      `${PORTAL_ACCOUNT_SELECT}
        AND u.public_id = $1
        LIMIT 1`,
      [publicId],
    );
    return rows[0] ?? null;
  }

  async findProfileByCustomerId(customerId: bigint): Promise<PortalProfileRow | null> {
    const { rows } = await this.db.query<PortalProfileRow>(
      `SELECT c.id                       AS customer_id,
              c.public_id::text          AS public_id,
              c.customer_code,
              c.full_name,
              c.phone,
              c.email,
              c.address,
              c.service_type,
              c.pppoe_username,
              c.customer_status,
              c.isolate_status,
              c.isolated_at,
              c.subscription_start_date,
              c.subscription_end_date,
              c.billing_cycle_day,
              c.promise_to_pay_date,
              c.promise_to_pay_until,
              c.promise_to_pay_count,
              c.balance_idr,
              c.plan_id,
              p.nama                     AS plan_nama,
              p.speed_down_kbps          AS plan_speed_down_kbps,
              p.speed_up_kbps            AS plan_speed_up_kbps,
              p.monthly_price_idr        AS plan_monthly_price_idr,
              p.mikrotik_profile_name    AS plan_mikrotik_profile_name
         FROM customers c
         LEFT JOIN service_plans p ON p.id = c.plan_id
        WHERE c.id = $1
          AND c.deleted_at IS NULL
        LIMIT 1`,
      [customerId],
    );
    return rows[0] ?? null;
  }

  async listInvoicesByCustomerId(customerId: bigint, limit: number): Promise<PortalInvoiceRow[]> {
    const { rows } = await this.db.query<PortalInvoiceRow>(
      `SELECT i.id,
              i.invoice_number,
              i.invoice_type,
              i.invoice_status,
              i.issue_date,
              i.due_date,
              i.billing_period_start,
              i.billing_period_end,
              i.total_idr,
              i.paid_amount_idr,
              GREATEST(i.total_idr - i.paid_amount_idr, 0) AS outstanding_idr,
              i.unique_code,
              i.unique_code_active,
              i.va_number,
              i.payment_method,
              i.paid_at
         FROM invoices i
        WHERE i.customer_id = $1
        ORDER BY i.due_date DESC, i.id DESC
        LIMIT $2`,
      [customerId, limit],
    );
    return rows;
  }

  async findOutstanding(customerId: bigint): Promise<PortalOutstandingRow> {
    const { rows } = await this.db.query<PortalOutstandingRow>(
      `SELECT MIN(i.id)                                                  AS invoice_id,
              (ARRAY_AGG(i.invoice_number ORDER BY i.due_date ASC))[1]   AS invoice_number,
              MIN(i.due_date)                                            AS due_date,
              COALESCE(SUM(GREATEST(i.total_idr - i.paid_amount_idr, 0)), 0)::bigint AS outstanding_idr,
              COUNT(*)::int                                              AS open_invoice_count
         FROM invoices i
        WHERE i.customer_id = $1
          AND i.invoice_status IN ('issued', 'pending', 'partial')`,
      [customerId],
    );
    return (
      rows[0] ?? {
        invoice_id: null,
        invoice_number: null,
        due_date: null,
        outstanding_idr: 0n,
        open_invoice_count: 0,
      }
    );
  }

  async findInvoiceForCustomer(
    customerId: bigint,
    invoiceId: bigint,
  ): Promise<PortalInvoiceRow | null> {
    const { rows } = await this.db.query<PortalInvoiceRow>(
      `SELECT i.id,
              i.invoice_number,
              i.invoice_type,
              i.invoice_status,
              i.issue_date,
              i.due_date,
              i.billing_period_start,
              i.billing_period_end,
              i.total_idr,
              i.paid_amount_idr,
              GREATEST(i.total_idr - i.paid_amount_idr, 0) AS outstanding_idr,
              i.unique_code,
              i.unique_code_active,
              i.va_number,
              i.payment_method,
              i.paid_at
         FROM invoices i
        WHERE i.id = $1
          AND i.customer_id = $2
        LIMIT 1`,
      [invoiceId, customerId],
    );
    return rows[0] ?? null;
  }

  async findUsageSummary(
    pppoeUsername: string,
    sinceDays: number,
  ): Promise<{ bytes_in: bigint; bytes_out: bigint; sessions: number }> {
    const { rows } = await this.db.query<{
      bytes_in: bigint;
      bytes_out: bigint;
      sessions: number;
    }>(
      `SELECT COALESCE(SUM(COALESCE(bytes_in, 0)), 0)::bigint  AS bytes_in,
              COALESCE(SUM(COALESCE(bytes_out, 0)), 0)::bigint AS bytes_out,
              COUNT(*)::int                                   AS sessions
         FROM pppoe_sessions
        WHERE username = $1
          AND started_at >= (now() - make_interval(days => $2::int))`,
      [pppoeUsername, sinceDays],
    );
    return rows[0] ?? { bytes_in: 0n, bytes_out: 0n, sessions: 0 };
  }

  /** Daftar laporan gangguan milik pelanggan (selaras dengan kolom trouble_tickets di TicketDao). */
  async listTicketsByCustomerId(customerId: bigint, limit: number): Promise<PortalTicketRow[]> {
    const { rows } = await this.db.query<PortalTicketRow>(
      `SELECT id,
              ticket_number,
              judul,
              deskripsi,
              ticket_priority AS priority,
              ticket_status   AS status,
              resolution_note,
              resolved_at,
              created_at
         FROM trouble_tickets
        WHERE customer_id = $1
          AND deleted_at IS NULL
        ORDER BY id DESC
        LIMIT $2`,
      [customerId, limit],
    );
    return rows;
  }

  /** Simpan laporan gangguan baru dari portal pelanggan agar langsung muncul di TicketsPage admin. */
  async insertCustomerTicket(input: {
    ticketNumber: string;
    customerId: bigint;
    judul: string;
    deskripsi: string | null;
    priority: string;
  }): Promise<PortalTicketRow> {
    const { rows } = await this.db.query<PortalTicketRow>(
      `INSERT INTO trouble_tickets (
         ticket_number,
         customer_id,
         ticket_source,
         judul,
         deskripsi,
         ticket_priority,
         ticket_status
       ) VALUES (
         $1, $2, 'customer', $3, $4, $5, 'open'
       )
       RETURNING id,
                 ticket_number,
                 judul,
                 deskripsi,
                 ticket_priority AS priority,
                 ticket_status   AS status,
                 resolution_note,
                 resolved_at,
                 created_at`,
      [input.ticketNumber, input.customerId, input.judul, input.deskripsi, input.priority],
    );
    return rows[0]!;
  }

  async recordLoginFailure(
    userId: bigint,
    maxFailed: number,
    lockMinutes: number,
  ): Promise<number> {
    const { rows } = await this.db.query<{ failed_login_count: number }>(
      `UPDATE users
          SET failed_login_count = failed_login_count + 1,
              locked_until       = CASE
                                     WHEN failed_login_count + 1 >= $2
                                     THEN now() + make_interval(mins => $3::int)
                                     ELSE locked_until
                                   END,
              record_version     = record_version + 1
        WHERE id = $1
        RETURNING failed_login_count`,
      [userId, maxFailed, lockMinutes],
    );
    return rows[0]?.failed_login_count ?? 0;
  }

  async recordLoginSuccess(userId: bigint): Promise<void> {
    await this.db.query(
      `UPDATE users
          SET failed_login_count = 0,
              locked_until       = NULL,
              last_login_at      = now(),
              record_version     = record_version + 1
        WHERE id = $1`,
      [userId],
    );
  }

  async insertAudit(input: {
    actorUserId: bigint;
    action: string;
    entity: string;
    entityId: bigint | null;
    requestId: string | null;
    clientIp: string | null;
    afterJson: Record<string, unknown> | null;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO audit_logs
         (actor_user_id, actor_kind, action, entity, entity_id, request_id, client_ip, after_json)
       VALUES ($1, 'customer', $2, $3, $4, $5, $6::inet, $7::jsonb)`,
      [
        input.actorUserId,
        input.action,
        input.entity,
        input.entityId,
        input.requestId,
        input.clientIp,
        input.afterJson === null ? null : JSON.stringify(input.afterJson),
      ],
    );
  }
}