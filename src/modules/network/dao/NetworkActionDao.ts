/**
 * NetworkActionDao — Operasi DB untuk `network_action_jobs` & `network_routers`.
 * ---------------------------------------------------------------------------
 * Menjamin idempotensi eksekusi aksi jaringan dengan `idempotency_key` dan
 * pencatatan state `queued` -> `running` -> `succeeded` | `skipped` | `dead_letter`.
 */
import type { TxClient } from '../../../core/database/transaction.js';
import type { NetworkActionType } from '../../../queues/contracts.js';

export type NetworkActionStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'dead_letter'
  | 'cancelled'
  | 'skipped';

export interface CustomerNetworkTargetRow {
  readonly customer_id: bigint;
  readonly customer_code: string;
  readonly full_name: string;
  readonly pppoe_username: string | null;
  readonly isolate_status: string;
  readonly plan_nama: string | null;
  readonly mikrotik_profile_name: string | null;
  readonly router_id: bigint | null;
  readonly router_kode: string | null;
  readonly router_is_active: boolean;
  readonly rate_limit_per_sec: number;
  readonly max_concurrent_jobs: number;
  readonly min_write_interval_ms: number;
  readonly last_cpu_load_pct: number | null;
}

export interface NetworkActionJobRow {
  readonly id: bigint;
  readonly job_ref: string;
  readonly action_type: NetworkActionType;
  readonly customer_id: bigint | null;
  readonly customer_code?: string | null;
  readonly customer_name?: string | null;
  readonly network_router_id: bigint | null;
  readonly router_kode?: string | null;
  readonly target_profile: string | null;
  readonly previous_profile: string | null;
  readonly idempotency_key: string | null;
  readonly action_status: NetworkActionStatus;
  readonly bull_job_id: string | null;
  readonly source: string;
  readonly attempts: number;
  readonly max_attempts: number;
  readonly error_code: string | null;
  readonly error_message: string | null;
  readonly scheduled_at: string;
  readonly started_at: string | null;
  readonly finished_at: string | null;
  readonly created_at: string;
}

export interface NetworkRouterRow {
  readonly id: bigint;
  readonly kode: string;
  readonly nama: string;
  readonly router_role: string;
  readonly host: string;
  readonly api_port: number;
  readonly api_ssl_port: number;
  readonly use_tls: boolean;
  readonly api_username: string;
  readonly api_password_ref: string;
  readonly model: string | null;
  readonly ros_version: string | null;
  readonly rate_limit_per_sec: number;
  readonly max_concurrent_jobs: number;
  readonly min_write_interval_ms: number;
  readonly is_master: boolean;
  readonly is_active: boolean;
  readonly last_seen_at: string | null;
  readonly last_cpu_load_pct: number | null;
  readonly health_status: string;
}

function toBigInt(v: bigint | string | number): bigint {
  return typeof v === 'bigint' ? v : BigInt(v);
}

export class NetworkActionDao {
  constructor(private readonly db: TxClient) {}

  async getCustomerNetworkTarget(customerId: bigint): Promise<CustomerNetworkTargetRow | null> {
    const sql = `
      SELECT c.id                     AS customer_id,
             c.customer_code,
             c.full_name,
             c.pppoe_username,
             c.isolate_status,
             p.nama                   AS plan_nama,
             p.mikrotik_profile_name,
             r.id                     AS router_id,
             r.kode                   AS router_kode,
             COALESCE(r.is_active, TRUE)                  AS router_is_active,
             COALESCE(r.rate_limit_per_sec, 5)::int       AS rate_limit_per_sec,
             COALESCE(r.max_concurrent_jobs, 1)::int      AS max_concurrent_jobs,
             COALESCE(r.min_write_interval_ms, 250)::int  AS min_write_interval_ms,
             r.last_cpu_load_pct::int                     AS last_cpu_load_pct
        FROM customers c
        LEFT JOIN service_plans p ON p.id = c.plan_id
        LEFT JOIN network_routers r ON r.id = c.network_router_id
       WHERE c.id = $1
       LIMIT 1
    `;
    const { rows } = await this.db.query<CustomerNetworkTargetRow>(sql, [customerId]);
    if (!rows[0]) return null;
    return {
      ...rows[0],
      customer_id: toBigInt(rows[0].customer_id),
      router_id: rows[0].router_id !== null ? toBigInt(rows[0].router_id) : null,
      router_is_active: rows[0].router_is_active ?? true,
    };
  }

  async ensureAndStartJob(input: {
    jobRef: string;
    actionType: NetworkActionType;
    customerId: bigint;
    networkRouterId: bigint | null;
    targetProfile: string | null;
    idempotencyKey: string;
    bullJobId: string;
    source: string;
    payload: Record<string, unknown>;
    now: Date;
  }): Promise<{ job: NetworkActionJobRow; alreadyTerminal: boolean }> {
    const existingRes = await this.db.query<NetworkActionJobRow>(
      `SELECT id, job_ref, action_type, customer_id, network_router_id,
              target_profile, previous_profile, idempotency_key, action_status,
              bull_job_id, source, attempts, max_attempts, error_code, error_message,
              scheduled_at::text AS scheduled_at,
              started_at::text AS started_at,
              finished_at::text AS finished_at,
              created_at::text AS created_at
         FROM network_action_jobs
        WHERE idempotency_key = $1
        ORDER BY id DESC
        LIMIT 1
        FOR UPDATE`,
      [input.idempotencyKey],
    );

    const existing = existingRes.rows[0];
    if (existing) {
      if (
        existing.action_status === 'succeeded' ||
        existing.action_status === 'skipped' ||
        existing.action_status === 'dead_letter'
      ) {
        return {
          job: { ...existing, id: toBigInt(existing.id) },
          alreadyTerminal: true,
        };
      }

      const updated = await this.db.query<NetworkActionJobRow>(
        `UPDATE network_action_jobs
            SET action_status = 'running',
                attempts      = LEAST(attempts + 1, max_attempts),
                started_at    = $2::timestamptz,
                bull_job_id   = $3
          WHERE id = $1
         RETURNING id, job_ref, action_type, customer_id, network_router_id,
                   target_profile, previous_profile, idempotency_key, action_status,
                   bull_job_id, source, attempts, max_attempts, error_code, error_message,
                   scheduled_at::text AS scheduled_at,
                   started_at::text AS started_at,
                   finished_at::text AS finished_at,
                   created_at::text AS created_at`,
        [toBigInt(existing.id), input.now, input.bullJobId],
      );
      return {
        job: { ...updated.rows[0]!, id: toBigInt(updated.rows[0]!.id) },
        alreadyTerminal: false,
      };
    }

    const inserted = await this.db.query<NetworkActionJobRow>(
      `INSERT INTO network_action_jobs (
         job_ref, action_type, customer_id, network_router_id,
         target_profile, idempotency_key, action_status, bull_job_id,
         payload_json, source, attempts, max_attempts, scheduled_at, started_at
       ) VALUES (
         $1, $2, $3, $4,
         $5, $6, 'running', $7,
         $8::jsonb, $9, 1, 5, $10::timestamptz, $10::timestamptz
       )
       RETURNING id, job_ref, action_type, customer_id, network_router_id,
                 target_profile, previous_profile, idempotency_key, action_status,
                 bull_job_id, source, attempts, max_attempts, error_code, error_message,
                 scheduled_at::text AS scheduled_at,
                 started_at::text AS started_at,
                 finished_at::text AS finished_at,
                 created_at::text AS created_at`,
      [
        input.jobRef.slice(0, 64),
        input.actionType,
        input.customerId,
        input.networkRouterId,
        input.targetProfile,
        input.idempotencyKey,
        input.bullJobId.slice(0, 64),
        JSON.stringify(input.payload),
        input.source,
        input.now,
      ],
    );

    return {
      job: { ...inserted.rows[0]!, id: toBigInt(inserted.rows[0]!.id) },
      alreadyTerminal: false,
    };
  }

  async markSucceeded(
    jobId: bigint,
    previousProfile: string | null,
    finishedAt: Date,
  ): Promise<void> {
    await this.db.query(
      `UPDATE network_action_jobs
          SET action_status    = 'succeeded',
              previous_profile = COALESCE($2, previous_profile),
              finished_at      = $3::timestamptz,
              error_code       = NULL,
              error_message    = NULL
        WHERE id = $1`,
      [jobId, previousProfile, finishedAt],
    );
  }

  async markSkipped(
    jobId: bigint,
    reason: string,
    previousProfile: string | null,
    finishedAt: Date,
  ): Promise<void> {
    await this.db.query(
      `UPDATE network_action_jobs
          SET action_status    = 'skipped',
              reason           = $2,
              previous_profile = COALESCE($3, previous_profile),
              finished_at      = $4::timestamptz
        WHERE id = $1`,
      [jobId, reason.slice(0, 160), previousProfile, finishedAt],
    );
  }

  async markFailed(input: {
    jobId: bigint;
    attempts: number;
    maxAttempts: number;
    errorCode: string;
    errorMessage: string;
    now: Date;
  }): Promise<NetworkActionStatus> {
    const nextStatus: NetworkActionStatus =
      input.attempts >= input.maxAttempts ? 'dead_letter' : 'queued';
    await this.db.query(
      `UPDATE network_action_jobs
          SET action_status = $2,
              error_code    = $3,
              error_message = $4,
              scheduled_at  = $5::timestamptz + (attempts * INTERVAL '30 seconds'),
              finished_at   = CASE WHEN $2 = 'dead_letter' THEN $5::timestamptz ELSE finished_at END,
              updated_at    = $5::timestamptz
        WHERE id = $1`,
      [
        input.jobId,
        nextStatus,
        input.errorCode.slice(0, 64),
        input.errorMessage.slice(0, 400),
        input.now,
      ],
    );
    return nextStatus;
  }

  async listRouters(): Promise<NetworkRouterRow[]> {
    const { rows } = await this.db.query<NetworkRouterRow>(
      `SELECT id, kode, nama, router_role, host, api_port, api_ssl_port,
              use_tls, api_username, api_password_ref, model, ros_version,
              rate_limit_per_sec::int AS rate_limit_per_sec,
              max_concurrent_jobs::int AS max_concurrent_jobs,
              min_write_interval_ms::int AS min_write_interval_ms,
              is_master, is_active,
              last_seen_at::text AS last_seen_at,
              last_cpu_load_pct::int AS last_cpu_load_pct,
              health_status
         FROM network_routers
        ORDER BY is_master DESC, kode ASC`,
    );
    return rows.map((r) => ({ ...r, id: toBigInt(r.id) }));
  }

  async findRouterById(routerId: bigint): Promise<NetworkRouterRow | null> {
    const { rows } = await this.db.query<NetworkRouterRow>(
      `SELECT id, kode, nama, router_role, host, api_port, api_ssl_port,
              use_tls, api_username, api_password_ref, model, ros_version,
              rate_limit_per_sec::int AS rate_limit_per_sec,
              max_concurrent_jobs::int AS max_concurrent_jobs,
              min_write_interval_ms::int AS min_write_interval_ms,
              is_master, is_active,
              last_seen_at::text AS last_seen_at,
              last_cpu_load_pct::int AS last_cpu_load_pct,
              health_status
         FROM network_routers
        WHERE id = $1
        LIMIT 1`,
      [routerId],
    );
    return rows[0] ? { ...rows[0], id: toBigInt(rows[0].id) } : null;
  }

  async findRouterByKode(kode: string): Promise<NetworkRouterRow | null> {
    const { rows } = await this.db.query<NetworkRouterRow>(
      `SELECT id, kode, nama, router_role, host, api_port, api_ssl_port,
              use_tls, api_username, api_password_ref, model, ros_version,
              rate_limit_per_sec::int AS rate_limit_per_sec,
              max_concurrent_jobs::int AS max_concurrent_jobs,
              min_write_interval_ms::int AS min_write_interval_ms,
              is_master, is_active,
              last_seen_at::text AS last_seen_at,
              last_cpu_load_pct::int AS last_cpu_load_pct,
              health_status
         FROM network_routers
        WHERE kode = $1
        LIMIT 1`,
      [kode],
    );
    return rows[0] ? { ...rows[0], id: toBigInt(rows[0].id) } : null;
  }

  async setRouterActive(routerId: bigint, isActive: boolean): Promise<NetworkRouterRow | null> {
    await this.db.query(
      `UPDATE network_routers
          SET is_active      = $2,
              record_version = record_version + 1
        WHERE id = $1`,
      [routerId, isActive],
    );
    return this.findRouterById(routerId);
  }

  async updateRouterHealth(input: {
    routerId: bigint;
    cpuLoadPct: number;
    rosVersion: string;
    model: string;
    healthStatus: 'healthy' | 'degraded' | 'unreachable';
    now: Date;
  }): Promise<void> {
    await this.db.query(
      `UPDATE network_routers
          SET last_cpu_load_pct = $2::smallint,
              ros_version       = $3,
              model             = $4,
              health_status     = $5,
              last_seen_at      = $6::timestamptz,
              record_version    = record_version + 1
        WHERE id = $1`,
      [
        input.routerId,
        Math.min(Math.max(Math.round(input.cpuLoadPct), 0), 100),
        input.rosVersion.slice(0, 24),
        input.model.slice(0, 48),
        input.healthStatus,
        input.now,
      ],
    );
  }

  async recordCustomerMacLocked(customerId: bigint, lockedAt: Date): Promise<void> {
    await this.db.query(
      `UPDATE customers
          SET mac_locked_at  = $2::timestamptz,
              record_version = record_version + 1
        WHERE id = $1`,
      [customerId, lockedAt],
    );
  }

  async listRouterCustomersForReconcile(routerId: bigint): Promise<
    Array<{
      customer_id: bigint;
      customer_code: string;
      pppoe_username: string;
      isolate_status: string;
      expected_profile: string;
    }>
  > {
    const { rows } = await this.db.query<{
      customer_id: bigint;
      customer_code: string;
      pppoe_username: string;
      isolate_status: string;
      expected_profile: string;
    }>(
      `SELECT c.id AS customer_id,
              c.customer_code,
              c.pppoe_username,
              c.isolate_status,
              CASE WHEN c.isolate_status <> 'normal'
                   THEN 'ISOLIR'
                   ELSE COALESCE(p.mikrotik_profile_name, 'DEFAULT-PLAN')
              END AS expected_profile
         FROM customers c
         LEFT JOIN service_plans p ON p.id = c.plan_id
        WHERE c.network_router_id = $1
          AND c.customer_status = 'active'
          AND c.deleted_at IS NULL
          AND c.pppoe_username IS NOT NULL`,
      [routerId],
    );
    return rows.map((r) => ({ ...r, customer_id: toBigInt(r.customer_id) }));
  }

  async listJobs(filter: {
    status?: string | undefined;
    actionType?: string | undefined;
    limit: number;
    offset: number;
  }): Promise<{ rows: NetworkActionJobRow[]; total: number }> {
    const conditions: string[] = [];
    const values: unknown[] = [];

    if (filter.status && filter.status.trim() !== '') {
      values.push(filter.status.trim());
      conditions.push(`j.action_status = $${values.length}`);
    }
    if (filter.actionType && filter.actionType.trim() !== '') {
      values.push(filter.actionType.trim());
      conditions.push(`j.action_type = $${values.length}`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows: countRows } = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM network_action_jobs j ${where}`,
      values,
    );
    const total = countRows[0]?.total ?? 0;

    values.push(filter.limit, filter.offset);
    const limitIdx = values.length - 1;
    const offsetIdx = values.length;

    const { rows } = await this.db.query<NetworkActionJobRow>(
      `SELECT j.id,
              j.job_ref,
              j.action_type,
              j.customer_id,
              c.customer_code,
              c.full_name AS customer_name,
              j.network_router_id,
              r.kode AS router_kode,
              j.target_profile,
              j.previous_profile,
              j.idempotency_key,
              j.action_status,
              j.bull_job_id,
              j.source,
              j.attempts::int AS attempts,
              j.max_attempts::int AS max_attempts,
              j.error_code,
              j.error_message,
              j.scheduled_at::text AS scheduled_at,
              j.started_at::text AS started_at,
              j.finished_at::text AS finished_at,
              j.created_at::text AS created_at
         FROM network_action_jobs j
         LEFT JOIN customers c ON c.id = j.customer_id
         LEFT JOIN network_routers r ON r.id = j.network_router_id
         ${where}
        ORDER BY j.id DESC
        LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      values,
    );

    return {
      rows: rows.map((r) => ({
        ...r,
        id: toBigInt(r.id),
        customer_id: r.customer_id !== null ? toBigInt(r.customer_id) : null,
        network_router_id: r.network_router_id !== null ? toBigInt(r.network_router_id) : null,
      })),
      total,
    };
  }
}