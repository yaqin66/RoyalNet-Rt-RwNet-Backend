/**
 * NetworkMonitoringService — Layanan pembacaan status router, outbox, dan job
 * aksi jaringan untuk dashboard staf & administrator.
 */
import type { TxClient } from '../../../core/database/transaction.js';
import { NetworkActionDao, type NetworkActionJobRow, type NetworkRouterRow } from '../dao/NetworkActionDao.js';
import { OutboxDao, type OutboxEventRow, type OutboxStateSummary } from '../dao/OutboxDao.js';
import type { OutboxPublisher, PublishBatchResult } from '../../../workers/outboxPublisher.worker.js';
import type {
  MikroTikTransport,
} from '../../../integrations/mikrotik/FakeMikroTikTransport.js';

export interface SuspensionCustomerDto {
  readonly id: string;
  readonly customerCode: string;
  readonly fullName: string;
  readonly phone: string | null;
  readonly pppoeUsername: string | null;
  readonly isolateStatus: string;
  readonly isolatedAt: string | null;
  readonly isolationMethod: string | null;
  readonly promiseToPayDate: string | null;
  readonly promiseToPayUntil: string | null;
  readonly promiseToPayCount: number;
  readonly planName: string | null;
  readonly planPrice: string | null;
}

export interface SpeedBoostItemDto {
  readonly id: string;
  readonly customerId: string;
  readonly customerCode: string;
  readonly fullName: string;
  readonly pppoeUsername: string | null;
  readonly baseProfileName: string;
  readonly boostProfileName: string;
  readonly boostType: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly boostStatus: string;
  readonly notes: string | null;
}

export interface PppTrafficDto {
  readonly interfaceName: string;
  readonly rxBps: string;
  readonly txBps: string;
}

export interface PppSecretDto {
  readonly username: string;
  readonly profile: string;
  readonly disabled: boolean;
  readonly callerIdMac: string | null;
}

export interface PppActiveSessionDto {
  readonly id: string;
  readonly username: string;
  readonly service: string;
  readonly callerIdMac: string | null;
  readonly address: string | null;
  readonly uptime: string;
  readonly bytesIn: string;
  readonly bytesOut: string;
}

export interface NetworkRouterDto {
  readonly id: string;
  readonly kode: string;
  readonly nama: string;
  readonly routerRole: string;
  readonly host: string;
  readonly apiPort: number;
  readonly useTls: boolean;
  readonly apiUsername: string;
  readonly apiPasswordRef: string;
  readonly model: string | null;
  readonly rosVersion: string | null;
  readonly rateLimitPerSec: number;
  readonly maxConcurrentJobs: number;
  readonly minWriteIntervalMs: number;
  readonly isMaster: boolean;
  readonly isActive: boolean;
  readonly lastSeenAt: string | null;
  readonly lastCpuLoadPct: number | null;
  readonly healthStatus: string;
}

export interface OutboxEventDto {
  readonly id: string;
  readonly eventId: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly eventType: string;
  readonly queueName: string | null;
  readonly dedupeKey: string | null;
  readonly publishState: string;
  readonly attempts: number;
  readonly availableAt: string;
  readonly publishedAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
}

export interface NetworkActionJobDto {
  readonly id: string;
  readonly jobRef: string;
  readonly actionType: string;
  readonly customerId: string | null;
  readonly customerCode: string | null;
  readonly customerName: string | null;
  readonly networkRouterId: string | null;
  readonly routerKode: string | null;
  readonly targetProfile: string | null;
  readonly previousProfile: string | null;
  readonly idempotencyKey: string | null;
  readonly actionStatus: string;
  readonly bullJobId: string | null;
  readonly source: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly scheduledAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly createdAt: string;
}

function toRouterDto(r: NetworkRouterRow): NetworkRouterDto {
  return {
    id: r.id.toString(),
    kode: r.kode,
    nama: r.nama,
    routerRole: r.router_role,
    host: r.host,
    apiPort: r.api_port,
    useTls: r.use_tls,
    apiUsername: r.api_username,
    apiPasswordRef: r.api_password_ref,
    model: r.model,
    rosVersion: r.ros_version,
    rateLimitPerSec: r.rate_limit_per_sec,
    maxConcurrentJobs: r.max_concurrent_jobs,
    minWriteIntervalMs: r.min_write_interval_ms,
    isMaster: r.is_master,
    isActive: r.is_active,
    lastSeenAt: r.last_seen_at,
    lastCpuLoadPct: r.last_cpu_load_pct,
    healthStatus: r.health_status,
  };
}

function toOutboxDto(e: OutboxEventRow): OutboxEventDto {
  return {
    id: e.id.toString(),
    eventId: e.event_id,
    aggregateType: e.aggregate_type,
    aggregateId: e.aggregate_id.toString(),
    eventType: e.event_type,
    queueName: e.queue_name,
    dedupeKey: e.dedupe_key,
    publishState: e.publish_state,
    attempts: e.attempts,
    availableAt: e.available_at,
    publishedAt: e.published_at,
    lastError: e.last_error,
    createdAt: e.created_at,
  };
}

function toJobDto(j: NetworkActionJobRow): NetworkActionJobDto {
  return {
    id: j.id.toString(),
    jobRef: j.job_ref,
    actionType: j.action_type,
    customerId: j.customer_id !== null ? j.customer_id.toString() : null,
    customerCode: j.customer_code ?? null,
    customerName: j.customer_name ?? null,
    networkRouterId: j.network_router_id !== null ? j.network_router_id.toString() : null,
    routerKode: j.router_kode ?? null,
    targetProfile: j.target_profile,
    previousProfile: j.previous_profile,
    idempotencyKey: j.idempotency_key,
    actionStatus: j.action_status,
    bullJobId: j.bull_job_id,
    source: j.source,
    attempts: j.attempts,
    maxAttempts: j.max_attempts,
    errorCode: j.error_code,
    errorMessage: j.error_message,
    scheduledAt: j.scheduled_at,
    startedAt: j.started_at,
    finishedAt: j.finished_at,
    createdAt: j.created_at,
  };
}

export class NetworkMonitoringService {
  constructor(
    private readonly db: TxClient,
    private readonly publisher?: OutboxPublisher | undefined,
    private readonly transport?: MikroTikTransport | undefined,
  ) {}

  async listRouters(): Promise<{ data: NetworkRouterDto[] }> {
    const dao = new NetworkActionDao(this.db);
    const rows = await dao.listRouters();
    return { data: rows.map(toRouterDto) };
  }

  async listOutboxEvents(filter: {
    state?: string | undefined;
    queueName?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  }): Promise<{
    data: OutboxEventDto[];
    total: number;
    summary: OutboxStateSummary;
    limit: number;
    offset: number;
  }> {
    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 100);
    const offset = Math.max(filter.offset ?? 0, 0);
    const dao = new OutboxDao(this.db);
    const { rows, total, summary } = await dao.listEvents({
      state: filter.state,
      queueName: filter.queueName,
      limit,
      offset,
    });
    return { data: rows.map(toOutboxDto), total, summary, limit, offset };
  }

  async listActionJobs(filter: {
    status?: string | undefined;
    actionType?: string | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
  }): Promise<{ data: NetworkActionJobDto[]; total: number; limit: number; offset: number }> {
    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 100);
    const offset = Math.max(filter.offset ?? 0, 0);
    const dao = new NetworkActionDao(this.db);
    const { rows, total } = await dao.listJobs({
      status: filter.status,
      actionType: filter.actionType,
      limit,
      offset,
    });
    return { data: rows.map(toJobDto), total, limit, offset };
  }

  async triggerPublishOnce(): Promise<PublishBatchResult> {
    if (!this.publisher) {
      throw new Error('Outbox publisher tidak terkonfigurasi');
    }
    return this.publisher.runOnce();
  }

  /**
   * Aktifkan / nonaktifkan router (Kill Switch per-router).
   * Saat `isActive = false`, worker otomatis melewati semua job untuk router ini.
   */
  async setRouterActive(routerId: bigint, isActive: boolean): Promise<NetworkRouterDto | null> {
    const dao = new NetworkActionDao(this.db);
    const updated = await dao.setRouterActive(routerId, isActive);
    return updated ? toRouterDto(updated) : null;
  }

  /**
   * Jadwalkan aksi jaringan pelanggan (`isolate`, `unisolate`, `provision`, `mac_bind`)
   * ke tabel `outbox_events` (INVARIANT: tidak pernah memanggil RouterOS di jalur HTTP).
   */
  async enqueueCustomerAction(input: {
    customerId: bigint;
    actionType: 'isolate' | 'unisolate' | 'provision' | 'mac_bind';
    macAddress?: string | undefined;
  }): Promise<{ dedupeKey: string; eventType: string }> {
    const eventType = `network.${input.actionType}.requested`;
    const stamp = new Date().toISOString().slice(0, 16);
    const dedupeKey = `${input.actionType}:${input.customerId}:${stamp}`;
    await this.db.query(
      `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json)
       VALUES ('customer', $1, $2, 'network', $3, $4::jsonb)
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [
        input.customerId,
        eventType,
        dedupeKey,
        JSON.stringify({
          customerId: input.customerId.toString(),
          actionType: input.actionType,
          macAddress: input.macAddress ?? null,
          trigger: 'staff',
        }),
      ],
    );
    return { dedupeKey, eventType };
  }

  /**
   * Jadwalkan capability probe read-only (`/system/resource/print`) via outbox.
   */
  async enqueueRouterProbe(routerId: bigint): Promise<{ dedupeKey: string; eventType: string }> {
    const eventType = 'network.health_check.requested';
    const stamp = new Date().toISOString().slice(0, 16);
    const dedupeKey = `probe:router:${routerId}:${stamp}`;
    await this.db.query(
      `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json)
       VALUES ('router', $1, $2, 'network', $3, $4::jsonb)
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [
        routerId,
        eventType,
        dedupeKey,
        JSON.stringify({
          routerId: routerId.toString(),
          trigger: 'staff',
        }),
      ],
    );
    return { dedupeKey, eventType };
  }

  /**
   * Baca daftar PPPoE Secrets dari router fisik secara aman.
   */
  async listPppSecrets(routerId: bigint): Promise<{ data: PppSecretDto[] }> {
    const dao = new NetworkActionDao(this.db);
    const router = await dao.findRouterById(routerId);
    if (!router) {
      throw new Error(`Router dengan ID ${routerId} tidak ditemukan`);
    }
    if (!this.transport) {
      throw new Error('Transport MikroTik tidak terpasang pada service');
    }

    const session = await this.transport.openSession(router.kode);
    try {
      const secrets = await session.listPppSecrets();
      return {
        data: secrets.map((s) => ({
          username: s.username,
          profile: s.profile,
          disabled: s.disabled,
          callerIdMac: s.callerIdMac,
        })),
      };
    } finally {
      await session.close();
    }
  }

  /**
   * Baca daftar sesi aktif PPPoE (`/ppp/active/print`) dari router fisik.
   */
  async listPppActiveSessions(routerId: bigint): Promise<{ data: PppActiveSessionDto[] }> {
    const dao = new NetworkActionDao(this.db);
    const router = await dao.findRouterById(routerId);
    if (!router) {
      throw new Error(`Router dengan ID ${routerId} tidak ditemukan`);
    }
    if (!this.transport) {
      throw new Error('Transport MikroTik tidak terpasang pada service');
    }

    const session = await this.transport.openSession(router.kode);
    try {
      const active = await session.listPppActiveSessions();
      return {
        data: active.map((a) => ({
          id: a.id,
          username: a.username,
          service: a.service,
          callerIdMac: a.callerIdMac,
          address: a.address,
          uptime: a.uptime,
          bytesIn: (a.bytesIn ?? 0n).toString(),
          bytesOut: (a.bytesOut ?? 0n).toString(),
        })),
      };
    } finally {
      await session.close();
    }
  }

  /**
   * Kick / disconnect sesi PPPoE aktif pada router.
   */
  async kickPppActiveSession(routerId: bigint, username: string): Promise<{ kicked: boolean }> {
    const dao = new NetworkActionDao(this.db);
    const router = await dao.findRouterById(routerId);
    if (!router) {
      throw new Error(`Router dengan ID ${routerId} tidak ditemukan`);
    }
    if (!this.transport) {
      throw new Error('Transport MikroTik tidak terpasang pada service');
    }

    const session = await this.transport.openSession(router.kode);
    try {
      const kicked = await session.kickActiveSession(username);
      return { kicked };
    } finally {
      await session.close();
    }
  }

  /**
   * Monitor live traffic per interface PPPoE.
   */
  async getInterfaceTraffic(routerId: bigint, interfaceName: string): Promise<{ data: PppTrafficDto }> {
    const dao = new NetworkActionDao(this.db);
    const router = await dao.findRouterById(routerId);
    if (!router) {
      throw new Error(`Router dengan ID ${routerId} tidak ditemukan`);
    }
    if (!this.transport) {
      throw new Error('Transport MikroTik tidak terpasang pada service');
    }

    const session = await this.transport.openSession(router.kode);
    try {
      const stats = await session.monitorInterfaceTraffic(interfaceName);
      return {
        data: {
          interfaceName: stats.interfaceName,
          rxBps: stats.rxBps.toString(),
          txBps: stats.txBps.toString(),
        },
      };
    } finally {
      await session.close();
    }
  }

  /**
   * Daftar pelanggan terisolir atau yang sedang dalam masa dispensasi janji bayar.
   */
  async listSuspensions(): Promise<{ data: SuspensionCustomerDto[] }> {
    const { rows } = await this.db.query<{
      id: string;
      customer_code: string;
      full_name: string;
      phone: string | null;
      pppoe_username: string | null;
      isolate_status: string;
      isolated_at: string | null;
      isolation_method: string | null;
      promise_to_pay_date: string | null;
      promise_to_pay_until: string | null;
      promise_to_pay_count: number;
      plan_name: string | null;
      plan_price: string | null;
    }>(
      `SELECT c.id::text,
              c.customer_code,
              c.full_name,
              c.phone,
              c.pppoe_username,
              c.isolate_status,
              c.isolated_at::text,
              c.isolation_method,
              c.promise_to_pay_date::text,
              c.promise_to_pay_until::text,
              c.promise_to_pay_count,
              p.nama AS plan_name,
              c.plan_monthly_price_idr::text AS plan_price
         FROM customers c
         LEFT JOIN service_plans p ON p.id = c.plan_id
        WHERE (c.isolate_status <> 'normal' OR c.promise_to_pay_until IS NOT NULL)
          AND c.deleted_at IS NULL
        ORDER BY c.isolated_at DESC NULLS LAST, c.id DESC
        LIMIT 100`,
    );

    return {
      data: rows.map((r) => ({
        id: r.id,
        customerCode: r.customer_code,
        fullName: r.full_name,
        phone: r.phone,
        pppoeUsername: r.pppoe_username,
        isolateStatus: r.isolate_status,
        isolatedAt: r.isolated_at,
        isolationMethod: r.isolation_method,
        promiseToPayDate: r.promise_to_pay_date,
        promiseToPayUntil: r.promise_to_pay_until,
        promiseToPayCount: r.promise_to_pay_count,
        planName: r.plan_name,
        planPrice: r.plan_price,
      })),
    };
  }

  /**
   * Berikan dispensasi janji bayar (Promise to Pay) & jadwalkan un-isolir sementara.
   */
  async grantPromiseToPay(input: {
    customerId: bigint;
    promiseDate: string;
    notes?: string;
  }): Promise<{ success: boolean; unisolatedUntil: string }> {
    const untilDate = new Date(`${input.promiseDate}T23:59:59+07:00`);

    await this.db.query(
      `UPDATE customers
          SET isolate_status        = 'normal',
              promise_to_pay_date   = $2::date,
              promise_to_pay_until  = $3::timestamptz,
              promise_to_pay_count  = promise_to_pay_count + 1,
              updated_at            = now(),
              record_version        = record_version + 1
        WHERE id = $1`,
      [input.customerId, input.promiseDate, untilDate],
    );

    await this.db.query(
      `INSERT INTO isolation_suspensions (
         customer_id, suspension_kind, method, ends_at, promise_to_pay_date, notes
       ) VALUES (
         $1, 'promise_to_pay', 'pppoe_profile', $2::timestamptz, $3::date, $4
       )`,
      [input.customerId, untilDate, input.promiseDate, input.notes ?? 'Dispensasi tempo oleh admin'],
    );

    await this.enqueueCustomerAction({
      customerId: input.customerId,
      actionType: 'unisolate',
    });

    return { success: true, unisolatedUntil: untilDate.toISOString() };
  }

  /**
   * Isolir manual pelanggan oleh staf.
   */
  async manualIsolate(input: { customerId: bigint; reason?: string }): Promise<{ success: boolean }> {
    await this.db.query(
      `UPDATE customers
          SET isolate_status   = 'suspended',
              isolated_at      = now(),
              isolation_method = 'pppoe_profile',
              updated_at       = now(),
              record_version   = record_version + 1
        WHERE id = $1`,
      [input.customerId],
    );

    await this.enqueueCustomerAction({
      customerId: input.customerId,
      actionType: 'isolate',
    });

    return { success: true };
  }


  /**
   * Daftar Speed Boost (aktif / riwayat).
   */
  async listSpeedBoosts(): Promise<{ data: SpeedBoostItemDto[] }> {
    const { rows } = await this.db.query<{
      id: string;
      customer_id: string;
      customer_code: string;
      full_name: string;
      pppoe_username: string | null;
      base_profile_name: string;
      boost_profile_name: string;
      boost_type: string;
      starts_at: string;
      ends_at: string;
      boost_status: string;
      notes: string | null;
    }>(
      `SELECT b.id::text,
              b.customer_id::text,
              c.customer_code,
              c.full_name,
              c.pppoe_username,
              b.base_profile_name,
              b.boost_profile_name,
              b.boost_type,
              b.starts_at::text,
              b.ends_at::text,
              b.boost_status,
              b.notes
         FROM speed_boosts b
         JOIN customers c ON c.id = b.customer_id
        ORDER BY b.id DESC
        LIMIT 100`,
    );

    return {
      data: rows.map((r) => ({
        id: r.id,
        customerId: r.customer_id,
        customerCode: r.customer_code,
        fullName: r.full_name,
        pppoeUsername: r.pppoe_username,
        baseProfileName: r.base_profile_name,
        boostProfileName: r.boost_profile_name,
        boostType: r.boost_type,
        startsAt: r.starts_at,
        endsAt: r.ends_at,
        boostStatus: r.boost_status,
        notes: r.notes,
      })),
    };
  }

  /**
   * Aktifkan Turbo Bandwidth (Speed Boost) sementara.
   */
  async createSpeedBoost(input: {
    customerId: bigint;
    boostProfileName: string;
    durationHours: number;
    notes?: string;
  }): Promise<{ boostId: string; endsAt: string }> {
    const { rows: custRows } = await this.db.query<{
      plan_id: string | null;
      mikrotik_profile_name: string | null;
    }>(
      `SELECT c.plan_id::text, p.mikrotik_profile_name
         FROM customers c
         LEFT JOIN service_plans p ON p.id = c.plan_id
        WHERE c.id = $1`,
      [input.customerId],
    );
    if (!custRows[0]) {
      throw new Error('Pelanggan tidak ditemukan');
    }

    const baseProfile = custRows[0].mikrotik_profile_name ?? 'DEFAULT-PLAN';
    const startsAt = new Date();
    const endsAt = new Date(startsAt.getTime() + input.durationHours * 3600 * 1000);

    const { rows: boostRows } = await this.db.query<{ id: string }>(
      `INSERT INTO speed_boosts (
         customer_id, base_plan_id, boost_profile_name, base_profile_name,
         boost_type, starts_at, ends_at, boost_status, notes
       ) VALUES (
         $1, $2, $3, $4, 'manual', $5, $6, 'active', $7
       )
       RETURNING id::text`,
      [
        input.customerId,
        custRows[0].plan_id,
        input.boostProfileName,
        baseProfile,
        startsAt,
        endsAt,
        input.notes ?? 'Speed Boost manual oleh admin',
      ],
    );

    await this.db.query(
      `UPDATE customers
          SET boost_profile_name = $2,
              boost_until        = $3,
              record_version     = record_version + 1,
              updated_at         = now()
        WHERE id = $1`,
      [input.customerId, input.boostProfileName, endsAt],
    );

    await this.enqueueCustomerAction({
      customerId: input.customerId,
      actionType: 'provision',
    });

    return { boostId: boostRows[0]!.id, endsAt: endsAt.toISOString() };
  }

  /**
   * Batalkan Speed Boost lebih awal.
   */
  async cancelSpeedBoost(boostId: bigint): Promise<{ success: boolean }> {
    const { rows } = await this.db.query<{ customer_id: string }>(
      `UPDATE speed_boosts
          SET boost_status = 'cancelled',
              updated_at   = now()
        WHERE id = $1
       RETURNING customer_id::text`,
      [boostId],
    );
    if (!rows[0]) throw new Error('Speed boost tidak ditemukan');

    const customerId = BigInt(rows[0].customer_id);
    await this.db.query(
      `UPDATE customers
          SET boost_profile_name = NULL,
              boost_until        = NULL,
              record_version     = record_version + 1,
              updated_at         = now()
        WHERE id = $1`,
      [customerId],
    );

    await this.enqueueCustomerAction({
      customerId,
      actionType: 'provision',
    });

    return { success: true };
  }
}




