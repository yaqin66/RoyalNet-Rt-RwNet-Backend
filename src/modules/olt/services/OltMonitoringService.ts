import { randomBytes } from 'node:crypto';
import {
  withTransaction,
  type Connectable,
  type ReleasableClient,
} from '../../../core/database/transaction.js';
import { TicketDao } from '../../tickets/dao/TicketDao.js';
import { OltDao, type OltRow } from '../dao/OltDao.js';
import { CdataSnmpClient, type CdataOnuDto } from './CdatasnmpClient.js';

export interface OpticalReadingDto {
  readonly id: string;
  readonly customerId: string;
  readonly customerCode: string;
  readonly customerName: string;
  readonly oltKode: string;
  readonly rxPowerDbm: string;
  readonly txPowerDbm: string | null;
  readonly opticalStatus: string;
  readonly isThresholdBreach: boolean;
  readonly recordedAt: string;
}

export interface IngestReadingInput {
  readonly customerId: bigint;
  readonly oltId: bigint;
  readonly oltPortId?: bigint | undefined;
  readonly rxPowerDbm: number;
  readonly txPowerDbm?: number | undefined;
  readonly opticalStatus: 'ok' | 'warning' | 'critical' | 'los' | 'unreachable';
}

export interface IngestReadingResult {
  readonly readingId: string;
  readonly ticketCreated: boolean;
  readonly ticketNumber: string | null;
}

export class OltMonitoringService {
  private pollingTimer: NodeJS.Timeout | null = null;
  private isPolling = false;

  constructor(private readonly pool: Connectable<ReleasableClient>) {}

  async listOlts(): Promise<{
    data: Array<Omit<OltRow, 'id'> & { id: string }>;
  }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new OltDao(client);
      const rows = await dao.listOlts();
      return {
        data: rows.map((r) => ({
          ...r,
          id: r.id.toString(),
        })),
      };
    });
  }

  async listReadings(): Promise<{ data: OpticalReadingDto[] }> {
    return withTransaction(this.pool, async (client) => {
      const dao = new OltDao(client);
      const rows = await dao.listRecentReadings(30);
      return {
        data: rows.map((r) => ({
          id: r.id.toString(),
          customerId: r.customer_id.toString(),
          customerCode: r.customer_code,
          customerName: r.customer_name,
          oltKode: r.olt_kode,
          rxPowerDbm: r.rx_power_dbm,
          txPowerDbm: r.tx_power_dbm,
          opticalStatus: r.optical_status,
          isThresholdBreach: r.is_threshold_breach,
          recordedAt: r.recorded_at,
        })),
      };
    });
  }

  async ingestReading(input: IngestReadingInput): Promise<IngestReadingResult> {
    const isLos = input.opticalStatus === 'los';
    const isLowRx = input.rxPowerDbm < -27.0;
    const isBreach = isLos || isLowRx;
    const now = new Date();

    return withTransaction(this.pool, async (client) => {
      const oltDao = new OltDao(client);
      const ticketDao = new TicketDao(client);

      const { readingId } = await oltDao.recordOpticalReading({
        customerId: input.customerId,
        oltId: input.oltId,
        oltPortId: input.oltPortId ?? null,
        rxPowerDbm: input.rxPowerDbm,
        txPowerDbm: input.txPowerDbm ?? null,
        opticalStatus: input.opticalStatus,
        isThresholdBreach: isBreach,
        recordedAt: now,
      });

      let ticketCreated = false;
      let ticketNumber: string | null = null;

      if (isBreach) {
        const autoRule = isLos ? 'optical_los' : 'optical_low_rx';
        const dedupeKey = `olt_${isLos ? 'los' : 'rx'}:${input.customerId}`;
        const stamp = now.toISOString().slice(0, 7).replace('-', '');
        const suffix = randomBytes(3).toString('hex').toUpperCase();
        const candidateNumber = `TKT-${stamp}-${suffix}`;

        const createdTicket = await ticketDao.insertTicketIdempotent({
          ticketNumber: candidateNumber,
          customerId: input.customerId,
          ticketSource: 'auto_monitoring',
          autoCreatedRule: autoRule,
          dedupeKey,
          judul: isLos
            ? `[AUTO-MONITORING] Kabel Optik Terputus (LOS) pada Pelanggan ID ${input.customerId}`
            : `[AUTO-MONITORING] Redaman Rendah (${input.rxPowerDbm} dBm < -27 dBm) pada Pelanggan ID ${input.customerId}`,
          deskripsi: `Sistem SNMP Polling mendeteksi rx_power=${input.rxPowerDbm} dBm, status=${input.opticalStatus}. Periksa kabel drop-wire & konektor ODP.`,
          priority: isLos ? 'critical' : 'high',
        });

        if (createdTicket) {
          ticketCreated = true;
          ticketNumber = createdTicket.ticket_number;

          await client.query(
            `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, queue_name, dedupe_key, payload_json)
             VALUES ('ticket', $1, 'notif.ticket_created', 'whatsapp', $2, $3::jsonb)
             ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
            [
              createdTicket.id,
              `notif_ticket:${createdTicket.id}`,
              JSON.stringify({
                ticketNumber: createdTicket.ticket_number,
                customerId: input.customerId.toString(),
                rule: autoRule,
                rxPowerDbm: input.rxPowerDbm,
              }),
            ],
          );
        }
      }

      return {
        readingId: readingId.toString(),
        ticketCreated,
        ticketNumber,
      };
    });
  }

  async listCachedOnus(host?: string): Promise<{
    host: string;
    total: number;
    lastSyncedAt: string | null;
    data: CdataOnuDto[];
  }> {
    const cleanHost =
      (host || process.env['CDATA_SNMP_HOST'] || '192.168.100.2')
        .trim()
        .replace(/^https?:\/\//, '')
        .split(':')[0] || '192.168.100.2';

    return withTransaction(this.pool, async (client) => {
      const dao = new OltDao(client);
      const { rows, lastSyncedAt } = await dao.listCachedOnus(cleanHost);
      return {
        host: cleanHost,
        total: rows.length,
        lastSyncedAt,
        data: rows,
      };
    });
  }

  async fetchCdataOnus(input: {
    host?: string;
    community?: string;
  }): Promise<{ host: string; total: number; lastSyncedAt: string; data: CdataOnuDto[] }> {
    const rawHost = (input.host || process.env['CDATA_SNMP_HOST'] || '192.168.100.2').trim();
    const cleanHost = rawHost.replace(/^https?:\/\//, '').split(':')[0] || '192.168.100.2';
    const community = (
      input.community ||
      process.env['CDATA_SNMP_COMMUNITY'] ||
      'royalnet_ro'
    ).trim();

    const snmpClient = new CdataSnmpClient(cleanHost, community);
    const { systemInfo, onus } = await snmpClient.fetchOltAndOnus();

    // 1. Simpan & perbarui data ONT + Redaman Optik ke olt_onus (transaksi utama)
    await withTransaction(this.pool, async (client) => {
      const dao = new OltDao(client);
      await dao.upsertCdataOnus(cleanHost, onus);
    });

    // 2. Sinkronkan metadata perangkat OLT di transaksi terpisah agar tidak membatalkan transaksi ONT
    try {
      await withTransaction(this.pool, async (client) => {
        const dao = new OltDao(client);
        await dao.syncOltDeviceFromSnmp(cleanHost, community, systemInfo);
      });
    } catch (err) {
      console.warn('[OLT-SYNC-DEVICE-SKIP]', err instanceof Error ? err.message : err);
    }

    const cached = await this.listCachedOnus(cleanHost);
    return {
      host: cleanHost,
      total: cached.total,
      lastSyncedAt: cached.lastSyncedAt ?? new Date().toISOString(),
      data: cached.data,
    };
  }

  startAutoPolling(intervalMs = 5 * 60 * 1000): void {
    if (this.pollingTimer) return;

    const runSync = async () => {
      if (this.isPolling) return;
      this.isPolling = true;
      try {
        await this.fetchCdataOnus({});
      } catch (err) {
        console.warn('[OLT-SNMP-POLL] Gagal sinkronisasi terjadwal:', err);
      } finally {
        this.isPolling = false;
      }
    };

    setTimeout(() => {
      void runSync();
    }, 10_000);

    this.pollingTimer = setInterval(() => {
      void runSync();
    }, intervalMs);
  }
}