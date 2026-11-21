import type { TxClient } from '../../../core/database/transaction.js';
import type { CdataOltSystemInfo, CdataOnuDto } from '../services/CdatasnmpClient.js';

export interface OltRow {
  readonly id: bigint;
  readonly kode: string;
  readonly nama: string;
  readonly vendor: string;
  readonly model: string | null;
  readonly mgmt_host: string;
  readonly snmp_port: number;
  readonly total_pon_ports: number;
  readonly is_active: boolean;
  readonly health_status: string;
  readonly last_polled_at: string | null;
}

export interface OpticalReadingInput {
  readonly customerId: bigint;
  readonly oltId: bigint;
  readonly oltPortId?: bigint | null | undefined;
  readonly ontIndex?: number | null | undefined;
  readonly ontSerialNumber?: string | null | undefined;
  readonly rxPowerDbm: number;
  readonly txPowerDbm?: number | null | undefined;
  readonly opticalStatus: 'ok' | 'warning' | 'critical' | 'los' | 'unreachable';
  readonly isThresholdBreach: boolean;
  readonly pollBatchRef?: string | null | undefined;
  readonly recordedAt: Date;
}

function toBigInt(v: bigint | string | number): bigint {
  return typeof v === 'bigint' ? v : BigInt(v);
}

export class OltDao {
  constructor(private readonly db: TxClient) {}

  async listOlts(): Promise<OltRow[]> {
    const { rows } = await this.db.query<OltRow>(
      `SELECT id, kode, nama, vendor, model, mgmt_host, snmp_port,
              total_pon_ports, is_active, health_status,
              last_polled_at::text AS last_polled_at
         FROM olts
        ORDER BY kode ASC`,
    );
    return rows.map((r) => ({ ...r, id: toBigInt(r.id) }));
  }

  async syncOltDeviceFromSnmp(
    oltHost: string,
    community: string,
    sys: CdataOltSystemInfo,
  ): Promise<void> {
    const now = new Date();
    const modelLabel = `${sys.model} (${sys.firmware})`;

    try {
      const { rows } = await this.db.query<{ id: bigint }>(
        `SELECT id FROM olts WHERE mgmt_host = $1 LIMIT 1`,
        [oltHost],
      );

      if (rows.length > 0) {
        await this.db.query(
          `UPDATE olts
              SET model = $2,
                  total_pon_ports = $3,
                  health_status = 'healthy',
                  is_active = TRUE,
                  last_polled_at = $4::timestamptz,
                  updated_at = $4::timestamptz
            WHERE id = $1`,
          [rows[0]!.id, modelLabel, sys.totalPonPorts, now],
        );
        return;
      }

      let popRes = await this.db.query<{ id: bigint }>(
        `SELECT id FROM pops ORDER BY id ASC LIMIT 1`,
      );
      if (popRes.rows.length === 0) {
        popRes = await this.db.query<{ id: bigint }>(
          `INSERT INTO pops (kode, nama) VALUES ('POP-01', 'POP Utama RoyalNet') RETURNING id`,
        );
      }
      const popId = popRes.rows[0]!.id;

      await this.db.query(
        `INSERT INTO olts (
           pop_id, kode, nama, vendor, model, mgmt_host, snmp_port,
           snmp_version, snmp_community_ref, total_pon_ports,
           is_active, health_status, last_polled_at, updated_at
         ) VALUES (
           $1, $2, $3, 'cdata', $4, $5, 161,
           'v2c', $6, $7,
           TRUE, 'healthy', $8::timestamptz, $8::timestamptz
         )`,
        [
          popId,
          `olt-${(oltHost.split('.').pop() || '1').padStart(2, '0')}`,
          `RoyalOLT ${sys.model}`,
          modelLabel,
          oltHost,
          community,
          sys.totalPonPorts,
          now,
        ],
      );
    } catch (err) {
      console.warn('[OLT-SYNC-DEVICE-WARN]', err instanceof Error ? err.message : err);
    }
  }

  async recordOpticalReading(input: OpticalReadingInput): Promise<{ readingId: bigint }> {
    const { rows } = await this.db.query<{ id: bigint }>(
      `INSERT INTO optical_power_readings (
         customer_id, olt_id, olt_port_id, ont_index, ont_serial_number,
         rx_power_dbm, tx_power_dbm, optical_status, is_threshold_breach,
         poll_source, poll_batch_ref, recorded_at
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6::numeric, $7::numeric, $8, $9,
         'snmp', $10, $11::timestamptz
       )
       RETURNING id`,
      [
        input.customerId,
        input.oltId,
        input.oltPortId ?? null,
        input.ontIndex ?? null,
        input.ontSerialNumber ?? null,
        input.rxPowerDbm,
        input.txPowerDbm ?? null,
        input.opticalStatus,
        input.isThresholdBreach,
        input.pollBatchRef ?? null,
        input.recordedAt,
      ],
    );

    await this.db.query(
      `UPDATE customers
          SET last_rx_power_dbm      = $2::numeric,
              last_tx_power_dbm      = $3::numeric,
              last_optical_status    = $4,
              last_optical_polled_at = $5::timestamptz,
              record_version         = record_version + 1
        WHERE id = $1`,
      [
        input.customerId,
        input.rxPowerDbm,
        input.txPowerDbm ?? null,
        input.opticalStatus,
        input.recordedAt,
      ],
    );

    return { readingId: toBigInt(rows[0]!.id) };
  }

  async listRecentReadings(limit = 30): Promise<Array<{
    id: bigint;
    customer_id: bigint;
    customer_code: string;
    customer_name: string;
    olt_kode: string;
    rx_power_dbm: string;
    tx_power_dbm: string | null;
    optical_status: string;
    is_threshold_breach: boolean;
    recorded_at: string;
  }>> {
    const { rows } = await this.db.query<{
      id: bigint;
      customer_id: bigint;
      customer_code: string;
      customer_name: string;
      olt_kode: string;
      rx_power_dbm: string;
      tx_power_dbm: string | null;
      optical_status: string;
      is_threshold_breach: boolean;
      recorded_at: string;
    }>(
      `SELECT r.id,
              r.customer_id,
              c.customer_code,
              c.full_name AS customer_name,
              o.kode AS olt_kode,
              r.rx_power_dbm::text AS rx_power_dbm,
              r.tx_power_dbm::text AS tx_power_dbm,
              r.optical_status,
              r.is_threshold_breach,
              r.recorded_at::text AS recorded_at
         FROM optical_power_readings r
         JOIN customers c ON c.id = r.customer_id
         JOIN olts o ON o.id = r.olt_id
        ORDER BY r.id DESC
        LIMIT $1::int`,
      [limit],
    );
    return rows.map((row) => ({
      ...row,
      id: toBigInt(row.id),
      customer_id: toBigInt(row.customer_id),
    }));
  }

  async upsertCdataOnus(oltHost: string, onus: CdataOnuDto[]): Promise<void> {
    const now = new Date();
    const activeKeys: string[] = [];

    for (const o of onus) {
      activeKeys.push(`${o.ponPort}:${o.onuId}`);
      await this.db.query(
        `INSERT INTO olt_onus (
           olt_host, pon_port, onu_id, onu_name, description,
           vendor, model, serial_number, sw_version, hw_version,
           status, running_state, rx_power_dbm, tx_power_dbm, optical_status,
           last_down_cause, last_down_cause_label,
           online_duration_seconds, last_down_at, last_up_at,
           line_profile, service_profile, last_seen_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10,
           $11, $12, $13::numeric, $14::numeric, $15,
           $16, $17,
           $18, $19, $20,
           $21, $22, $23::timestamptz, $23::timestamptz
         )
         ON CONFLICT (olt_host, pon_port, onu_id) DO UPDATE SET
           onu_name = EXCLUDED.onu_name,
           description = EXCLUDED.description,
           vendor = EXCLUDED.vendor,
           model = EXCLUDED.model,
           serial_number = EXCLUDED.serial_number,
           sw_version = EXCLUDED.sw_version,
           hw_version = EXCLUDED.hw_version,
           status = EXCLUDED.status,
           running_state = EXCLUDED.running_state,
           rx_power_dbm = COALESCE(EXCLUDED.rx_power_dbm, olt_onus.rx_power_dbm),
           tx_power_dbm = COALESCE(EXCLUDED.tx_power_dbm, olt_onus.tx_power_dbm),
           optical_status = CASE
             WHEN EXCLUDED.rx_power_dbm IS NOT NULL THEN EXCLUDED.optical_status
             ELSE olt_onus.optical_status
           END,
           last_down_cause = EXCLUDED.last_down_cause,
           last_down_cause_label = EXCLUDED.last_down_cause_label,
           online_duration_seconds = EXCLUDED.online_duration_seconds,
           line_profile = EXCLUDED.line_profile,
           service_profile = EXCLUDED.service_profile,
           last_seen_at = EXCLUDED.last_seen_at,
           updated_at = EXCLUDED.updated_at`,
        [
          oltHost,
          o.ponPort,
          o.onuId,
          o.onuName,
          o.description,
          o.vendor,
          o.model,
          o.serialNumber,
          o.swVersion,
          o.hwVersion,
          o.status,
          o.runningState,
          o.rxPowerDbm,
          o.txPowerDbm,
          o.opticalStatus,
          o.lastDownCause,
          o.lastDownCauseLabel,
          o.onlineDurationSeconds,
          o.lastDownAt,
          o.lastUpAt,
          o.lineProfile,
          o.serviceProfile,
          now,
        ],
      );
    }

    if (activeKeys.length > 0) {
      await this.db.query(
        `UPDATE olt_onus
            SET status = 'los',
                running_state = 0,
                optical_status = 'los',
                last_down_cause = 1,
                last_down_cause_label = 'Tidak Terdeteksi di Tabel Aktif (SNMP)',
                last_down_at = COALESCE(last_down_at, $2::timestamptz),
                updated_at = $2::timestamptz
          WHERE olt_host = $1
            AND status = 'online'
            AND (pon_port || ':' || onu_id::text) <> ALL($3::text[])`,
        [oltHost, now, activeKeys],
      );
    } else {
      await this.db.query(
        `UPDATE olt_onus
            SET status = 'los',
                running_state = 0,
                optical_status = 'los',
                last_down_cause = 1,
                last_down_cause_label = 'Tidak Terdeteksi di Tabel Aktif (SNMP)',
                last_down_at = COALESCE(last_down_at, $2::timestamptz),
                updated_at = $2::timestamptz
          WHERE olt_host = $1 AND status = 'online'`,
        [oltHost, now],
      );
    }
  }

  async listCachedOnus(oltHost?: string): Promise<{
    rows: CdataOnuDto[];
    lastSyncedAt: string | null;
  }> {
    const { rows } = await this.db.query<{
      pon_port: string;
      onu_id: number;
      onu_name: string;
      description: string;
      vendor: string;
      model: string;
      serial_number: string;
      sw_version: string;
      hw_version: string;
      status: 'online' | 'los' | 'dying_gasp' | 'offline';
      running_state: number;
      rx_power_dbm: string | null;
      tx_power_dbm: string | null;
      optical_status: 'ok' | 'warning' | 'critical' | 'los' | 'unknown';
      last_down_cause: number;
      last_down_cause_label: string;
      online_duration_seconds: string;
      last_down_at: string | null;
      last_up_at: string | null;
      line_profile: string;
      service_profile: string;
      updated_at: string;
    }>(
      `SELECT pon_port, onu_id, onu_name, description, vendor, model,
              serial_number, sw_version, hw_version, status, running_state,
              rx_power_dbm::text, tx_power_dbm::text, optical_status,
              last_down_cause, last_down_cause_label,
              online_duration_seconds::text,
              last_down_at::text, last_up_at::text,
              line_profile, service_profile,
              updated_at::text
         FROM olt_onus
        WHERE ($1::text IS NULL OR olt_host = $1)
        ORDER BY pon_port ASC, onu_id ASC`,
      [oltHost ?? null],
    );

    const lastSyncedAt =
      rows.length > 0
        ? rows.reduce((max, r) => (r.updated_at > max ? r.updated_at : max), rows[0]!.updated_at)
        : null;

    return {
      lastSyncedAt,
      rows: rows.map((r) => ({
        ponPort: r.pon_port,
        onuId: r.onu_id,
        onuName: r.onu_name,
        description: r.description,
        vendor: r.vendor,
        model: r.model,
        serialNumber: r.serial_number,
        swVersion: r.sw_version,
        hwVersion: r.hw_version,
        status: r.status,
        runningState: r.running_state,
        rxPowerDbm: r.rx_power_dbm !== null ? Number(r.rx_power_dbm) : null,
        txPowerDbm: r.tx_power_dbm !== null ? Number(r.tx_power_dbm) : null,
        opticalStatus: r.optical_status || 'unknown',
        lastDownCause: r.last_down_cause,
        lastDownCauseLabel: r.last_down_cause_label,
        onlineDurationSeconds: Number(r.online_duration_seconds || 0),
        lastDownAt: r.last_down_at,
        lastUpAt: r.last_up_at,
        lineProfile: r.line_profile,
        serviceProfile: r.service_profile,
      })),
    };
  }
}