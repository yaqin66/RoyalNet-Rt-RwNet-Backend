import type { TxClient } from '../../../core/database/transaction.js';

export interface CustomerSummaryRow {
  readonly id: bigint;
  readonly public_id: string;
  readonly customer_code: string;
  readonly full_name: string;
  readonly phone: string;
  readonly email: string | null;
  readonly pppoe_username: string | null;
  readonly service_type: string;
  readonly plan_id: bigint | null;
  readonly plan_kode: string | null;
  readonly plan_nama: string | null;
  readonly plan_monthly_price_idr: bigint;
  readonly customer_status: string;
  readonly isolate_status: string;
  readonly subscription_start_date: string | null;
  readonly subscription_end_date: string | null;
  readonly balance_idr: bigint;
  readonly last_rx_power_dbm: string | null;
  readonly last_optical_status: string;
  readonly address: string | null;
  readonly created_at: Date;
}

export interface CustomerDetailRow extends CustomerSummaryRow {
  readonly user_id: bigint | null;
  readonly agent_id: bigint | null;
  readonly agent_kode: string | null;
  readonly network_router_id: bigint | null;
  readonly router_kode: string | null;
  readonly mac_address_locked: string | null;
  readonly mac_address_last_seen: string | null;
  readonly billing_cycle_day: number | null;
  readonly promise_to_pay_date: string | null;
  readonly promise_to_pay_until: Date | null;
  readonly promise_to_pay_count: number;
  readonly fup_status: string;
  readonly boost_profile_name: string | null;
  readonly boost_until: Date | null;
  readonly kelurahan: string | null;
  readonly kecamatan: string | null;
  readonly kota: string | null;
  readonly kode_pos: string | null;
  readonly latitude: string | null;
  readonly longitude: string | null;
  readonly router_serial_no: string | null;
  readonly notes: string | null;
  readonly updated_at: Date;
}

const CUSTOMER_SUMMARY_COLUMNS = `
  c.id, c.public_id::text AS public_id, c.customer_code, c.full_name, c.phone, c.email,
  c.pppoe_username, c.service_type, c.plan_id,
  p.kode AS plan_kode, p.nama AS plan_nama,
  c.plan_monthly_price_idr, c.customer_status, c.isolate_status,
  c.subscription_start_date::text, c.subscription_end_date::text,
  c.balance_idr, c.last_rx_power_dbm::text, c.last_optical_status,
  c.address, c.created_at
`;

export interface CustomerFilter {
  readonly search?: string;
  readonly status?: string;
  readonly isolateStatus?: string;
  readonly planId?: bigint;
  readonly limit: number;
  readonly offset: number;
}

export class CustomerDao {
  constructor(private readonly db: TxClient) {}

  async list(filter: CustomerFilter): Promise<{ rows: CustomerSummaryRow[]; total: number }> {
    const conditions: string[] = ['c.deleted_at IS NULL'];
    const values: unknown[] = [];

    if (filter.status) {
      values.push(filter.status);
      conditions.push(`c.customer_status = $${values.length}`);
    }

    if (filter.isolateStatus) {
      values.push(filter.isolateStatus);
      conditions.push(`c.isolate_status = $${values.length}`);
    }

    if (filter.planId) {
      values.push(filter.planId);
      conditions.push(`c.plan_id = $${values.length}`);
    }

    if (filter.search && filter.search.trim() !== '') {
      values.push(`%${filter.search.trim()}%`);
      const idx = values.length;
      conditions.push(
        `(c.full_name ILIKE $${idx} OR c.customer_code ILIKE $${idx} OR c.phone ILIKE $${idx} OR c.pppoe_username ILIKE $${idx})`,
      );
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const countSql = `SELECT count(*)::int AS total FROM customers c ${whereClause}`;
    const { rows: countRows } = await this.db.query<{ total: number }>(countSql, values);
    const total = countRows[0]?.total ?? 0;

    const limit = Math.min(Math.max(filter.limit, 1), 100);
    const offset = Math.max(filter.offset, 0);
    values.push(limit, offset);

    const dataSql = `
      SELECT ${CUSTOMER_SUMMARY_COLUMNS}
        FROM customers c
        LEFT JOIN service_plans p ON p.id = c.plan_id
       ${whereClause}
       ORDER BY c.created_at DESC, c.id DESC
       LIMIT $${values.length - 1} OFFSET $${values.length}
    `;

    const { rows } = await this.db.query<CustomerSummaryRow>(dataSql, values);
    return { rows, total };
  }

  async findByPublicId(publicId: string): Promise<CustomerDetailRow | null> {
    const sql = `
      SELECT ${CUSTOMER_SUMMARY_COLUMNS},
             c.user_id, c.agent_id, a.kode_agen AS agent_kode,
             c.network_router_id, r.kode AS router_kode,
             c.mac_address_locked::text, c.mac_address_last_seen::text,
             c.billing_cycle_day, c.promise_to_pay_date::text,
             c.promise_to_pay_until, c.promise_to_pay_count,
             c.fup_status, c.boost_profile_name, c.boost_until,
             c.kelurahan, c.kecamatan, c.kota, c.kode_pos,
             c.latitude::text, c.longitude::text,
             c.router_serial_no, c.notes, c.updated_at
        FROM customers c
        LEFT JOIN service_plans p ON p.id = c.plan_id
        LEFT JOIN agents a ON a.id = c.agent_id
        LEFT JOIN network_routers r ON r.id = c.network_router_id
       WHERE c.public_id = $1
         AND c.deleted_at IS NULL
       LIMIT 1
    `;
    const { rows } = await this.db.query<CustomerDetailRow>(sql, [publicId]);
    return rows[0] ?? null;
  }

  async insert(input: {
    userId: bigint;
    publicId: string;
    customerCode: string;
    fullName: string;
    phone: string;
    email?: string | null;
    serviceType: string;
    planId: bigint;
    planPriceIdr: bigint;
    pppoeUsername?: string | null;
    address?: string | null;
    networkRouterId?: bigint | null;
    agentId?: bigint | null;
  }): Promise<{ id: bigint; public_id: string; customer_code: string }> {
    const sql = `
      INSERT INTO customers (
        user_id, public_id, customer_code, full_name, phone, email,
        service_type, plan_id, plan_monthly_price_idr,
        pppoe_username, address, network_router_id, agent_id,
        customer_status, isolate_status
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9,
        $10, $11, $12, $13,
        'active', 'normal'
      )
      RETURNING id, public_id::text AS public_id, customer_code, phone, full_name
    `;

    const { rows } = await this.db.query<{ id: bigint; public_id: string; customer_code: string }>(sql, [
      input.userId,
      input.publicId,
      input.customerCode,
      input.fullName,
      input.phone,
      input.email ?? null,
      input.serviceType,
      input.planId,
      input.planPriceIdr,
      input.pppoeUsername ?? null,
      input.address ?? null,
      input.networkRouterId ?? null,
      input.agentId ?? null,
    ]);

    return rows[0]!;
  }

  async updateStatus(
    publicId: string,
    status: string,
  ): Promise<{ public_id: string; customer_status: string } | null> {
    const sql = `
      UPDATE customers
         SET customer_status = $2,
             updated_at = now(),
             record_version = record_version + 1
       WHERE public_id = $1
         AND deleted_at IS NULL
      RETURNING public_id::text AS public_id, customer_status
    `;
    const { rows } = await this.db.query<{ public_id: string; customer_status: string }>(sql, [
      publicId,
      status,
    ]);
    return rows[0] ?? null;
  }

  async updateByPublicId(
    publicId: string,
    input: {
      fullName: string;
      phone: string;
      email?: string | null;
      planId: bigint;
      planPriceIdr: bigint;
      pppoeUsername?: string | null;
      address?: string | null;
      networkRouterId?: bigint | null;
      subscriptionEndDate?: string | null;
    },
  ): Promise<{ id: bigint; public_id: string; customer_code: string } | null> {
    const sql = `
      UPDATE customers
         SET full_name = $2,
             phone = $3,
             email = $4,
             plan_id = $5,
             plan_monthly_price_idr = $6,
             pppoe_username = $7,
             address = $8,
             network_router_id = $9,
             subscription_end_date = COALESCE($10::date, subscription_end_date),
             billing_cycle_day = COALESCE(EXTRACT(DAY FROM $10::date)::int, billing_cycle_day),
             updated_at = now(),
             record_version = record_version + 1
       WHERE public_id = $1
         AND deleted_at IS NULL
      RETURNING id, public_id::text AS public_id, customer_code
    `;

    const { rows } = await this.db.query<{ id: bigint; public_id: string; customer_code: string }>(
      sql,
      [
        publicId,
        input.fullName,
        input.phone,
        input.email ?? null,
        input.planId,
        input.planPriceIdr,
        input.pppoeUsername ?? null,
        input.address ?? null,
        input.networkRouterId ?? null,
        input.subscriptionEndDate ?? null,
      ],
    );

    return rows[0] ?? null;
  }

  async softDeleteByPublicId(
    publicId: string,
  ): Promise<{
    id: bigint;
    public_id: string;
    customer_code: string;
    pppoe_username: string | null;
    network_router_id: bigint | null;
  } | null> {
    const sql = `
      UPDATE customers
         SET deleted_at = now(),
             customer_status = 'terminated',
             updated_at = now(),
             record_version = record_version + 1
       WHERE public_id = $1
         AND deleted_at IS NULL
      RETURNING id, public_id::text AS public_id, customer_code, pppoe_username, network_router_id
    `;

    const { rows } = await this.db.query<{
      id: bigint;
      public_id: string;
      customer_code: string;
      pppoe_username: string | null;
      network_router_id: bigint | null;
    }>(sql, [publicId]);

    return rows[0] ?? null;
  }
}