/**
 * ServicePlanDao — Akses data paket layanan FTTH/Hotspot.
 * ---------------------------------------------------------------------------
 * ATURAN (.clinerules §1):
 *  - DILARANG `SELECT *`; semua kolom harus ditulis eksplisit.
 *  - Raw SQL parameterized ($1, $2, ...).
 *  - Uang = BIGINT rupiah utuh.
 */
import type { TxClient } from '../../../core/database/transaction.js';

export interface ServicePlanRow {
  readonly id: bigint;
  readonly kode: string;
  readonly nama: string;
  readonly service_type: string;
  readonly speed_down_kbps: number;
  readonly speed_up_kbps: number;
  readonly mikrotik_profile_name: string;
  readonly boost_up_profile_name: string | null;
  readonly fup_down_profile_name: string | null;
  readonly monthly_price_idr: bigint;
  readonly installation_fee_idr: bigint;
  readonly tax_rate_percent: string;
  readonly proration_policy: string;
  readonly min_proration_days: number;
  readonly quota_gb_monthly: number | null;
  readonly fup_policy: string;
  readonly commission_onetime_idr: bigint;
  readonly commission_recurring_idr: bigint;
  readonly rw_net_share_idr: bigint;
  readonly billing_cycle_anchor: string;
  readonly is_active: boolean;
  readonly sort_order: number;
  readonly effective_from: string;
  readonly effective_until: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const PLAN_COLUMNS = `
  id, kode, nama, service_type, speed_down_kbps, speed_up_kbps,
  mikrotik_profile_name, boost_up_profile_name, fup_down_profile_name,
  monthly_price_idr, installation_fee_idr, tax_rate_percent::text,
  proration_policy, min_proration_days, quota_gb_monthly, fup_policy,
  commission_onetime_idr, commission_recurring_idr, rw_net_share_idr,
  billing_cycle_anchor, is_active, sort_order,
  effective_from::text, effective_until::text,
  created_at, updated_at
`;

export interface PlanFilter {
  readonly serviceType?: string;
  readonly isActive?: boolean;
}

export class ServicePlanDao {
  constructor(private readonly db: TxClient) {}

  async list(filter?: PlanFilter): Promise<ServicePlanRow[]> {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (filter?.serviceType !== undefined) {
      values.push(filter.serviceType);
      conditions.push(`service_type = $${values.length}`);
    }

    if (filter?.isActive !== undefined) {
      values.push(filter.isActive);
      conditions.push(`is_active = $${values.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const sql = `
      SELECT ${PLAN_COLUMNS}
        FROM service_plans
       ${whereClause}
       ORDER BY sort_order ASC, monthly_price_idr ASC, id ASC
    `;

    const { rows } = await this.db.query<ServicePlanRow>(sql, values);
    return rows;
  }

  async findById(id: bigint): Promise<ServicePlanRow | null> {
    const sql = `
      SELECT ${PLAN_COLUMNS}
        FROM service_plans
       WHERE id = $1
       LIMIT 1
    `;
    const { rows } = await this.db.query<ServicePlanRow>(sql, [id]);
    return rows[0] ?? null;
  }

  async findByKode(kode: string): Promise<ServicePlanRow | null> {
    const sql = `
      SELECT ${PLAN_COLUMNS}
        FROM service_plans
       WHERE upper(kode) = upper($1)
       LIMIT 1
    `;
    const { rows } = await this.db.query<ServicePlanRow>(sql, [kode]);
    return rows[0] ?? null;
  }

  async insert(input: {
    kode: string;
    nama: string;
    serviceType: string;
    speedDownKbps: number;
    speedUpKbps: number;
    mikrotikProfileName: string;
    monthlyPriceIdr: bigint;
    installationFeeIdr?: bigint;
    taxRatePercent?: number;
    prorationPolicy?: string;
    minProrationDays?: number;
    quotaGbMonthly?: number | null;
    fupPolicy?: string;
    commissionOnetimeIdr?: bigint;
    commissionRecurringIdr?: bigint;
    sortOrder?: number;
  }): Promise<ServicePlanRow> {
    const sql = `
      INSERT INTO service_plans (
        kode, nama, service_type, speed_down_kbps, speed_up_kbps,
        mikrotik_profile_name, monthly_price_idr, installation_fee_idr,
        tax_rate_percent, proration_policy, min_proration_days,
        quota_gb_monthly, fup_policy, commission_onetime_idr,
        commission_recurring_idr, sort_order
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8,
        $9, $10, $11,
        $12, $13, $14,
        $15, $16
      )
      RETURNING ${PLAN_COLUMNS}
    `;

    const { rows } = await this.db.query<ServicePlanRow>(sql, [
      input.kode,
      input.nama,
      input.serviceType,
      input.speedDownKbps,
      input.speedUpKbps,
      input.mikrotikProfileName,
      input.monthlyPriceIdr,
      input.installationFeeIdr ?? 0n,
      input.taxRatePercent ?? 11.0,
      input.prorationPolicy ?? 'daily_actual',
      input.minProrationDays ?? 0,
      input.quotaGbMonthly ?? null,
      input.fupPolicy ?? 'none',
      input.commissionOnetimeIdr ?? 0n,
      input.commissionRecurringIdr ?? 0n,
      input.sortOrder ?? 0,
    ]);

    return rows[0]!;
  }

  async updateActive(id: bigint, isActive: boolean): Promise<ServicePlanRow | null> {
    const sql = `
      UPDATE service_plans
         SET is_active = $2,
             updated_at = now(),
             record_version = record_version + 1
       WHERE id = $1
      RETURNING ${PLAN_COLUMNS}
    `;
    const { rows } = await this.db.query<ServicePlanRow>(sql, [id, isActive]);
    return rows[0] ?? null;
  }

  async update(
    id: bigint,
    input: {
      nama: string;
      speedDownKbps: number;
      speedUpKbps: number;
      mikrotikProfileName: string;
      monthlyPriceIdr: bigint;
      installationFeeIdr?: bigint;
      taxRatePercent?: number;
      sortOrder?: number;
    },
  ): Promise<ServicePlanRow | null> {
    const sql = `
      UPDATE service_plans
         SET nama                  = $2,
             speed_down_kbps       = $3,
             speed_up_kbps         = $4,
             mikrotik_profile_name = $5,
             monthly_price_idr     = $6,
             installation_fee_idr  = COALESCE($7, installation_fee_idr),
             tax_rate_percent      = COALESCE($8, tax_rate_percent),
             sort_order            = COALESCE($9, sort_order),
             updated_at            = now(),
             record_version        = record_version + 1
       WHERE id = $1
      RETURNING ${PLAN_COLUMNS}
    `;
    const { rows } = await this.db.query<ServicePlanRow>(sql, [
      id,
      input.nama,
      input.speedDownKbps,
      input.speedUpKbps,
      input.mikrotikProfileName,
      input.monthlyPriceIdr,
      input.installationFeeIdr ?? null,
      input.taxRatePercent ?? null,
      input.sortOrder ?? null,
    ]);
    return rows[0] ?? null;
  }

  async delete(id: bigint): Promise<{ deleted: boolean; hasActiveCustomers?: boolean }> {
    // Periksa apakah paket masih dipakai oleh pelanggan aktif
    const { rows: custCheck } = await this.db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM customers WHERE plan_id = $1 AND deleted_at IS NULL`,
      [id],
    );
    const inUse = Number(custCheck[0]?.count || '0');
    if (inUse > 0) {
      return { deleted: false, hasActiveCustomers: true };
    }

    const { rowCount } = await this.db.query(
      `DELETE FROM service_plans WHERE id = $1`,
      [id],
    );
    return { deleted: (rowCount ?? 0) > 0 };
  }
}

